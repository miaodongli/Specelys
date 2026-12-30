//! The server leases this handle. Only this module constructs the child
//! environment, owns its temporary projection and reaps the subprocess.
use super::{files, scratch};
use std::{
    env,
    ffi::OsStr,
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

const WORK: &str = "sps-work-";
#[cfg(not(target_os = "linux"))]
const TRANSFER: &str = "sps-handoff-";

// The receipt and OS lease are outside the subtree presented to a command.
// A bridge may disappear without executing Drop. A later server must never
// reclaim live sessions, foreign scratch trees, or unmarked legacy directories.
struct SessionDir {
    _lease: scratch::Scratch,
    data: PathBuf,
}
impl SessionDir {
    fn create(base: &Path, prefix: &str) -> io::Result<Self> {
        let lease = scratch::Scratch::new(base, prefix)?;
        let data = lease.path().join("session");
        files::private_dir(&data)?;
        Ok(Self {
            _lease: lease,
            data,
        })
    }
    fn path(&self) -> &Path {
        &self.data
    }
}
fn temporary_dir(prefix: &str) -> io::Result<SessionDir> {
    SessionDir::create(&scratch::job_base()?, prefix)
}
pub(crate) fn recover_sessions(base: &Path) {
    scratch::recover(base, WORK);
    #[cfg(not(target_os = "linux"))]
    scratch::recover(base, TRANSFER);
}
use tokio::{
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

pub(crate) struct BridgeProcess {
    child: Child,
    #[cfg(not(target_os = "linux"))]
    transfer: Option<SessionDir>,
    work: Option<SessionDir>,
}
impl BridgeProcess {
    pub(crate) fn start(temporary: bool, endpoint: Option<&OsStr>) -> io::Result<Self> {
        let mut cmd = Command::new(env::var_os("SPS_NODE").ok_or(io::ErrorKind::NotFound)?);
        cmd.arg(env::var_os("SPS_BRIDGE").ok_or(io::ErrorKind::NotFound)?)
            .env_clear();
        #[cfg(unix)]
        cmd.current_dir("/").env("PATH", "/usr/bin:/bin");
        #[cfg(windows)]
        {
            let system = super::win::system_root()?;
            cmd.current_dir(&system)
                .env("SystemRoot", &system)
                .env("WINDIR", &system)
                .env("PATH", system.join("System32"));
            for key in ["TEMP", "TMP", "LOCALAPPDATA", "APPDATA"] {
                if let Some(value) = env::var_os(key) {
                    cmd.env(key, value);
                }
            }
            cmd.creation_flags(0x08000000);
        }
        #[cfg(target_os = "macos")]
        if let Some(tmp) = env::var_os("TMPDIR") {
            cmd.env("TMPDIR", tmp);
        }
        #[cfg(not(target_os = "linux"))]
        let transfer = temporary_dir(TRANSFER)?;
        #[cfg(not(target_os = "linux"))]
        cmd.env("SPS_TRANSFER", transfer.path());
        if let Some(home) = env::var_os("HOME") {
            cmd.env("HOME", home);
        }
        // Only the local project guard uses this hint. Core receives a clean environment.
        if let Some(profile) = env::var_os("USERPROFILE") {
            cmd.env("USERPROFILE", profile);
        }
        if let Ok(cwd) = env::current_dir() {
            cmd.env("SPS_START_DIRECTORY", cwd);
        }
        #[cfg(target_os = "linux")]
        if let Ok(v) = env::var("WSL_INTEROP")
            && let Some(id) = v
                .strip_prefix("/run/WSL/")
                .and_then(|s| s.strip_suffix("_interop"))
            && id.parse::<u32>().is_ok()
        {
            cmd.env("WSL_INTEROP", v);
        }

        if let Some(url) = endpoint {
            cmd.env("SPS_TEST_RESPONSES_URL", url);
        }
        let work = temporary.then(|| temporary_dir(WORK)).transpose()?;
        if let Some(dir) = &work {
            cmd.env("SPS_SESSION_WORK", dir.path());
        }

        let mut proc = Self::spawn(cmd)?;
        proc.work = work;
        #[cfg(not(target_os = "linux"))]
        {
            proc.transfer = Some(transfer);
        }
        Ok(proc)
    }
    pub(crate) fn spawn(mut cmd: Command) -> io::Result<Self> {
        let child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(if cfg!(test) {
                Stdio::inherit()
            } else {
                Stdio::null()
            })
            .kill_on_drop(true)
            .spawn()?;
        Ok(Self {
            child,
            work: None,
            #[cfg(not(target_os = "linux"))]
            transfer: None,
        })
    }
    // No /proc on native desktop hosts. The trusted bridge copies only the
    // already-pinned archive to this private per-lease directory. No renderer path.
    #[cfg(not(target_os = "linux"))]
    pub(crate) fn package_file(&self, fd: u32) -> io::Result<std::fs::File> {
        let handoff = self
            .transfer
            .as_ref()
            .ok_or(io::ErrorKind::PermissionDenied)?;
        let file = handoff.path().join(format!("package-{fd}"));
        let opened = super::worker::open_output(&file)?;
        Ok(opened)
    }
    #[cfg(target_os = "linux")]
    /// Duplicate only a regular file pinned by our own (still leased) child.
    /// The descriptor stays open until this request has been answered.
    pub(crate) fn package_file(&self, fd: u32) -> io::Result<std::fs::File> {
        use std::os::unix::fs::MetadataExt;
        let pid = self.child.id().ok_or(io::ErrorKind::BrokenPipe)?;
        if fd < 3 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let file = std::fs::File::open(format!("/proc/{pid}/fd/{fd}"))?;
        let meta = file.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(file)
    }
    pub(crate) fn pipes(&mut self) -> (ChildStdin, ChildStdout) {
        (
            self.child.stdin.take().expect("piped stdin"),
            self.child.stdout.take().expect("piped stdout"),
        )
    }
    // Neither the bridge nor the model gets to choose a host cwd. The same
    // directory is maintained by ProjectView and reclaimed with this lease.
    pub(crate) async fn command(&self, cmd: &str) -> io::Result<(i32, String)> {
        #[cfg(target_os = "linux")]
        {
            let _ = cmd;
            Err(io::ErrorKind::Unsupported.into())
        }
        #[cfg(not(target_os = "linux"))]
        {
            use std::io::{Read, Seek};
            if cmd.trim().is_empty() || cmd.chars().count() > 8192 || cmd.contains('\0') {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let work = self
                .work
                .as_ref()
                .ok_or(io::ErrorKind::PermissionDenied)?
                .path();
            let private = self
                .transfer
                .as_ref()
                .ok_or(io::ErrorKind::PermissionDenied)?
                .path();
            let mut out = tempfile::tempfile_in(private)?;
            let mut worker = super::worker::command(work, cmd, &out)?;
            let status = timeout(Duration::from_secs(60), async {
                loop {
                    if let Some(r) = worker.poll()? {
                        return Ok::<_, io::Error>(r.status);
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
            .await??;
            drop(worker);
            out.rewind()?;
            let mut data = Vec::new();
            out.take(24_577).read_to_end(&mut data)?;
            let text = String::from_utf8_lossy(&data);
            let result = text
                .replace(work.to_string_lossy().as_ref(), "/work")
                .replace(private.to_string_lossy().as_ref(), "/private");
            Ok((
                status.code().unwrap_or(-1),
                result.chars().take(6000).collect(),
            ))
        }
    }
    pub(crate) fn running(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|s| s.is_none())
    }
    pub(crate) fn cancel_preparation(&mut self) {
        let _ = self.child.start_kill();
    }
    pub(crate) fn retire(self) {
        let work = self.work;
        #[cfg(not(target_os = "linux"))]
        let transfer = self.transfer;
        let mut child = self.child;

        tokio::spawn(async move {
            if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
            // Windows can refuse removal while the bridge still pins its
            // handoff directory. Release both leases after reaping the child.
            let _ = tokio::task::spawn_blocking(move || {
                drop(work);
                #[cfg(not(target_os = "linux"))]
                drop(transfer);
            })
            .await;
        });
    }
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use std::fs;
    #[test]
    fn recover_only_released_session_leases() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("private");
        files::private_dir(&base).unwrap();
        let live = SessionDir::create(&base, WORK).unwrap();
        let file = live.path().join("live");
        fs::write(&file, b"active").unwrap();
        let unknown = base.join(format!("{WORK}{}", "a".repeat(24)));
        files::private_dir(&unknown).unwrap();
        fs::write(unknown.join("keep"), b"user").unwrap();
        let name = format!("{WORK}{}", "b".repeat(24));
        let stale = base.join(&name);
        files::private_dir(&stale).unwrap();
        files::private_dir(&stale.join("session")).unwrap();
        fs::write(stale.join("session/partial"), b"fixture").unwrap();
        fs::write(stale.join(".sps-temporary-v1"), name).unwrap();
        recover_sessions(&base);
        assert!(!stale.exists());
        assert_eq!(fs::read(&file).unwrap(), b"active");
        assert_eq!(fs::read(unknown.join("keep")).unwrap(), b"user");
        drop(live);
        assert!(!file.exists());
    }
}

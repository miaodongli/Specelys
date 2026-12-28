//! The server leases this handle. Only this module constructs the child
//! environment, owns its temporary projection and reaps the subprocess.
use std::{env, ffi::OsStr, io, os::unix::fs::PermissionsExt, process::Stdio, time::Duration};
use tokio::{
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

pub(crate) struct BridgeProcess {
    child: Child,
    work: Option<tempfile::TempDir>,
}
impl BridgeProcess {
    pub(crate) fn start(temporary: bool, endpoint: Option<&OsStr>) -> io::Result<Self> {
        let mut cmd = Command::new(env::var_os("SPS_NODE").ok_or(io::ErrorKind::NotFound)?);
        cmd.arg(env::var_os("SPS_BRIDGE").ok_or(io::ErrorKind::NotFound)?)
            .current_dir("/")
            .env_clear()
            .env("PATH", "/usr/bin:/bin");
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
        let work = temporary
            .then(|| {
                tempfile::Builder::new()
                    .prefix("sps-work-")
                    .permissions(std::fs::Permissions::from_mode(0o700))
                    .tempdir()
            })
            .transpose()?;
        if let Some(dir) = &work {
            cmd.env("SPS_SESSION_WORK", dir.path());
        }

        let mut proc = Self::spawn(cmd)?;
        proc.work = work;
        Ok(proc)
    }
    pub(crate) fn spawn(mut cmd: Command) -> io::Result<Self> {
        let child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        Ok(Self { child, work: None })
    }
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
    pub(crate) fn running(&mut self) -> bool {
        self.child.try_wait().is_ok_and(|s| s.is_none())
    }
    pub(crate) fn cancel_preparation(&mut self) {
        let _ = self.child.start_kill();
    }
    pub(crate) fn retire(self) {
        let work = self.work;
        let mut child = self.child;

        tokio::spawn(async move {
            if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
            if let Some(dir) = work {
                // Directory cleanup can involve many generated files.
                let _ = tokio::task::spawn_blocking(move || drop(dir)).await;
            }
        });
    }
}

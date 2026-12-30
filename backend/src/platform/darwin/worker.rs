//! Darwin worker. Seatbelt enforces a default-deny profile even for native code.
//! Parameters are supplied with -D and never interpolated into a profile.
use super::{
    files,
    scratch::{self, Scratch},
};
use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io,
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
};
const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-exec (literal (param "ENTRY")) (literal "/bin/sh") (subpath "/bin"))
(allow process-fork)
(allow process-info* (target same-sandbox))
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))
(allow sysctl-write (sysctl-name "kern.grade_cputype"))
(allow file-read-data (literal "/dev/null") (literal "/dev/dtracehelper"))
(allow file-read* (subpath "/Library/Apple/System") (subpath "/private/var/db/uuidtext"))
(allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center"))
(allow file-read* (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone"))
(allow file-read* (literal "/dev/zero"))
(allow signal (target self))
(allow sysctl-read)
; dyld resolves system files from a descriptor for the volume root.
; Do not allow all of /System, which includes the Data volume.
(allow file-read* (literal "/"))
(allow file-read-metadata)
(allow system-mac-syscall (mac-policy-name "vnguard"))
(allow system-mac-syscall (require-all (mac-policy-name "Sandbox") (mac-syscall-number 67)))
(allow file-read* file-map-executable (subpath "/System/Library") (subpath "/usr/lib")
  (subpath "/Library/Apple/usr/lib") (subpath "/System/Cryptexes/OS/usr/lib")
  (subpath "/private/preboot/Cryptexes/OS/usr/lib")
  (subpath "/usr/share") (subpath "/bin") (subpath (param "PLUGIN")))
(allow file-read* (literal "/dev/urandom") (literal "/dev/random"))
(allow file-read* file-write* (literal "/dev/null") (subpath (param "JOB")))
(deny network*)
"#;

pub(crate) struct Workspace {
    private: Scratch,
    job: PathBuf,
}
impl Workspace {
    pub(crate) fn create() -> io::Result<Self> {
        let private = Scratch::new(&scratch::job_base()?, scratch::JOB)?;
        let job = private.path().join("job");
        files::private_dir(&job)?;
        files::private_dir(&job.join("home"))?;
        files::private_dir(&job.join("tmp"))?;
        Ok(Self { private, job })
    }
    pub(crate) fn path(&self) -> &Path {
        &self.job
    }
    pub(crate) fn close(self) -> io::Result<()> {
        self.private.close()
    }
    pub(crate) fn start(&self, plugin: &Path, args: &[impl AsRef<OsStr>]) -> io::Result<Worker> {
        let entry = plugin.join("run");
        if entry.canonicalize()? != entry
            || !files::executable(&entry)
            || self.job.canonicalize()? != self.job
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut cmd = Command::new("/usr/bin/sandbox-exec");
        cmd.env_clear()
            .current_dir(&self.job)
            .env("HOME", self.job.join("home"))
            .env("TMPDIR", self.job.join("tmp"))
            .env("PATH", "/bin")
            .env("LANG", "en_US.UTF-8")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .env("PYTHONUTF8", "1")
            .arg("-D")
            .arg(format!("PLUGIN={}", plugin.display()))
            .arg("-D")
            .arg(format!("JOB={}", self.job.display()))
            .arg("-D")
            .arg(format!("ENTRY={}", entry.display()))
            .args(["-p", PROFILE])
            .arg(entry)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(if cfg!(test) {
                Stdio::inherit()
            } else {
                Stdio::null()
            })
            .process_group(0);
        // SAFETY: setrlimit is async-signal-safe, no heap allocations in child.
        unsafe {
            cmd.pre_exec(|| {
                for (r, n) in [(libc::RLIMIT_CORE, 0), (libc::RLIMIT_FSIZE, 1 << 30)] {
                    if libc::setrlimit(
                        r,
                        &libc::rlimit {
                            rlim_cur: n,
                            rlim_max: n,
                        },
                    ) != 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                }
                Ok(())
            });
        }
        Ok(Worker(cmd.spawn()?))
    }
}
pub(crate) fn open_output(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let m = file.metadata()?;
    if !m.is_file() || m.nlink() != 1 || m.len() > 1 << 30 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}
pub(crate) struct Worker(Child);
pub(crate) struct Receipt {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}
impl Worker {
    pub(crate) fn poll(&mut self) -> io::Result<Option<Receipt>> {
        Ok(self.0.try_wait()?.map(|status| Receipt {
            status,
            stdout: vec![],
            stderr: vec![],
        }))
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        // SAFETY: signal the process group created for this invocation alone.
        unsafe {
            libc::kill(-(self.0.id() as libc::pid_t), libc::SIGKILL);
        }
        let _ = self.0.wait();
    }
}

pub(crate) fn command(work: &Path, command: &str, out: &File) -> io::Result<Worker> {
    if !work.is_dir() || work.canonicalize()? != work {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // Same deny-by-default policy. An ordinary command gets only the projected
    // copy and system executables; never point PLUGIN at a user installation.
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.env_clear()
        .current_dir(work)
        .env("HOME", work)
        .env("TMPDIR", work)
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "en_US.UTF-8")
        .args(["-D", "PLUGIN=/usr/bin", "-D", "ENTRY=/bin/sh"])
        .arg("-D")
        .arg(format!("JOB={}", work.display()))
        .args([
            "-p",
            &format!("{PROFILE}\n(allow process-exec (subpath \"/usr/bin\"))"),
            "/bin/sh",
            "-c",
            command,
        ])
        .stdin(Stdio::null())
        .stdout(out.try_clone()?)
        .stderr(out.try_clone()?)
        .process_group(0);
    // SAFETY: setrlimit is async-signal-safe.
    unsafe {
        cmd.pre_exec(|| {
            let bound = libc::rlimit {
                rlim_cur: 1 << 26,
                rlim_max: 1 << 26,
            };
            if libc::setrlimit(libc::RLIMIT_FSIZE, &bound) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(Worker(cmd.spawn()?))
}

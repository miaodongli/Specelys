//! Linux isolation shared by local plugins. The only host directory the
//! worker may modify is the private workspace of this particular request.
use super::scratch::{self, Scratch};
use std::{
    env,
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
};

const MAX_DIAGNOSTIC: u64 = 1024 * 1024;
const MAX_OUTPUT: u64 = 1024 * 1024 * 1024;

// Cache only the verified binary identity, never a result or a permission.
// A new inode, metadata change or new expected digest requires a fresh read.
#[derive(Clone, Eq, PartialEq)]
struct Verified {
    dev: u64,
    ino: u64,
    ctime: i64,
    nanos: i64,
    size: u64,
    digest: String,
}
fn sandbox() -> io::Result<PathBuf> {
    use std::sync::Mutex;
    static VERIFIED: Mutex<Option<Verified>> = Mutex::new(None);

    let vendor = match env::var_os("SPS_VENDOR") {
        Some(path) => PathBuf::from(path).canonicalize()?,
        #[cfg(test)]
        None => Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../vendor")
            .canonicalize()?,
        #[cfg(not(test))]
        None => PathBuf::from(env::var_os("SPS_WEB_ROOT").ok_or(io::ErrorKind::NotFound)?)
            .parent()
            .ok_or(io::ErrorKind::NotFound)?
            .canonicalize()?
            .join("vendor"),
    };
    let invalid = || io::Error::from(io::ErrorKind::InvalidData);
    let lock = super::files::read_file(&vendor.join("runtime-lock.json"), 256 << 10)
        .ok_or_else(invalid)?;
    let info: serde_json::Value = serde_json::from_slice(&lock)?;
    let role = info["roles"]["sandbox"].as_str().ok_or_else(invalid)?;
    if info["platform"] != "linux-x64"
        || !role.split('/').all(|x| {
            !x.is_empty()
                && !x.starts_with('.')
                && x.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
        })
    {
        return Err(invalid());
    }
    let bin = vendor.join("codex").join(role);
    if bin.canonicalize()? != bin || !super::files::executable(&bin) {
        return Err(invalid());
    }
    let metadata = bin.symlink_metadata()?;
    let identity = Verified {
        dev: metadata.dev(),
        ino: metadata.ino(),
        ctime: metadata.ctime(),
        nanos: metadata.ctime_nsec(),
        size: metadata.len(),
        digest: info["files"][role].as_str().ok_or_else(invalid)?.to_owned(),
    };
    let mut cache = VERIFIED.lock().map_err(|_| invalid())?;
    if cache.as_ref() != Some(&identity) {
        let bytes = super::files::read_file(&bin, 8 << 20).ok_or_else(invalid)?;
        if identity.digest != crate::integrity::digest(&bytes) {
            return Err(invalid());
        }
        *cache = Some(identity);
    }
    Ok(bin)
}

// Bind individual dependencies instead of /usr or /lib. In particular, nothing
// from the host's /home, /mnt, /etc, /run or WSL interoperability layer is shared.
fn command(plugin: &Path, job: &Path) -> io::Result<Command> {
    if !plugin.symlink_metadata()?.is_dir() || !plugin.join("run").symlink_metadata()?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut cmd = Command::new(sandbox()?);
    cmd.env_clear().stdin(Stdio::null()).args([
        "--unshare-all",
        "--unshare-user",
        "--disable-userns",
        "--assert-userns-disabled",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--hostname",
        "sps-worker",
        "--clearenv",
        "--setenv",
        "PATH",
        "/usr/bin:/bin",
        "--setenv",
        "HOME",
        "/job/home",
        "--setenv",
        "TMPDIR",
        "/job/tmp",
        "--setenv",
        "LANG",
        "C.UTF-8",
        "--setenv",
        "OPENBLAS_NUM_THREADS",
        "1",
        "--setenv",
        "OMP_NUM_THREADS",
        "1",
        "--setenv",
        "PYTHONDONTWRITEBYTECODE",
        "1",
        "--setenv",
        "PYTHONUTF8",
        "1",
        "--dev-bind",
        "/dev/null",
        "/dev/null",
        "--dev-bind",
        "/dev/urandom",
        "/dev/urandom",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--symlink",
        "job/tmp",
        "/tmp",
    ]);
    for path in ["/usr/bin/sh", "/usr/lib64/ld-linux-x86-64.so.2"] {
        cmd.args(["--ro-bind", path, path]);
    }
    for library in [
        "libc.so.6",
        "libm.so.6",
        "libpthread.so.0",
        "libdl.so.2",
        "librt.so.1",
        "libutil.so.1",
        "libgcc_s.so.1",
        "libstdc++.so.6",
        "libz.so.1",
    ] {
        let path = format!("/usr/lib/x86_64-linux-gnu/{library}");
        cmd.args(["--ro-bind", &path, &path]);
    }
    cmd.arg("--ro-bind")
        .arg(plugin)
        .args(["/plugin", "--bind"])
        .arg(job)
        .args([
            "/job",
            "--remount-ro",
            "/",
            "--chdir",
            "/job",
            "--",
            "/plugin/run",
        ]);
    // SAFETY: after fork use only async-signal-safe syscalls and stack values.
    unsafe {
        cmd.pre_exec(|| {
            for (resource, limit) in [(libc::RLIMIT_CORE, 0), (libc::RLIMIT_FSIZE, MAX_OUTPUT)] {
                let value = libc::rlimit {
                    rlim_cur: limit,
                    rlim_max: limit,
                };
                if libc::setrlimit(resource, &value) != 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    Ok(cmd)
}

pub(crate) struct Workspace {
    private: Scratch,
    job: PathBuf,
}

impl Workspace {
    pub(crate) fn create() -> io::Result<Self> {
        // Keep the enclosing directory inaccessible to the worker, so even
        // changing permissions on /job cannot expose files to other users.
        let private = Scratch::new(&env::temp_dir(), scratch::JOB)?;
        let job = private.path().join("job");
        fs::DirBuilder::new().mode(0o700).create(&job)?;
        fs::create_dir(job.join("tmp"))?;
        fs::create_dir(job.join("home"))?;
        Ok(Self { private, job })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.job
    }

    pub(crate) fn start(&self, plugin: &Path, args: &[impl AsRef<OsStr>]) -> io::Result<Worker> {
        // Never use a plugin-writable filename for logs, including on a second
        // invocation.
        let stdout = tempfile::tempfile_in(self.private.path())?;
        let stderr = tempfile::tempfile_in(self.private.path())?;
        let child = command(plugin, self.path())?
            .args(args)
            .stdout(stdout.try_clone()?)
            .stderr(stderr.try_clone()?)
            .spawn()?;
        Ok(Worker {
            child,
            stdout,
            stderr,
        })
    }

    pub(crate) fn close(self) -> io::Result<()> {
        self.private.close()
    }
}

// Call only for fixed output names under the workspace after the worker exits.
// Check the opened descriptor, not a pathname which could point to a FIFO,
// symlink into the host, or hard link to a staged input.
pub(crate) fn open_output(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let info = file.metadata()?;
    if !info.is_file() || info.nlink() != 1 || info.len() > MAX_OUTPUT {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

pub(crate) struct Worker {
    child: Child,
    stdout: File,
    stderr: File,
}

pub(crate) struct Receipt {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

fn diagnostic(file: &mut File) -> io::Result<Vec<u8>> {
    file.rewind()?;
    let mut bytes = Vec::new();
    file.take(MAX_DIAGNOSTIC + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_DIAGNOSTIC {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

impl Worker {
    pub(crate) fn poll(&mut self) -> io::Result<Option<Receipt>> {
        let Some(status) = self.child.try_wait()? else {
            return Ok(None);
        };
        Ok(Some(Receipt {
            status,
            stdout: diagnostic(&mut self.stdout)?,
            stderr: diagnostic(&mut self.stderr)?,
        }))
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        // Also runs for timeout, cancellation, poll errors and unwinding.
        // bwrap --die-with-parent tears down the entire PID namespace.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

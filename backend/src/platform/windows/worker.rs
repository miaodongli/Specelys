//! Each invocation has a fresh AppContainer SID, empty network capabilities
//! and a kill-on-close job. ACLs are set on private copies only.
use super::{
    files,
    scratch::{self, Scratch},
};
use std::{
    ffi::OsStr,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::ExitStatus,
};
#[path = "container.rs"]
mod container;
pub(crate) struct Workspace {
    private: Scratch,
    job: PathBuf,
}
impl Workspace {
    pub(crate) fn create() -> io::Result<Self> {
        let private = Scratch::new(&scratch::job_base()?, scratch::JOB)?;
        let job = private.path().join("job");
        fs::create_dir(&job)?;
        fs::create_dir(job.join("home"))?;
        fs::create_dir(job.join("tmp"))?;
        Ok(Self { private, job })
    }
    pub(crate) fn path(&self) -> &Path {
        &self.job
    }
    pub(crate) fn close(self) -> io::Result<()> {
        self.private.close()
    }
    pub(crate) fn start(&self, plugin: &Path, args: &[impl AsRef<OsStr>]) -> io::Result<Worker> {
        let diagnostic = args.len() == 1 && args[0].as_ref() == OsStr::new("--sps-check-guest");
        if !args.is_empty() && !diagnostic {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let copy = self.private.path().join("plugin");
        fs::create_dir(&copy)?;
        copy_package(plugin, &copy, 0, &mut (1u64 << 30))?;
        let source = copy.join("run");
        if files::worker_identity(&source).is_none() || copy.join("run.exe").try_exists()? {
            return Err(io::ErrorKind::InvalidData.into());
        }
        fs::rename(source, copy.join("run.exe"))?;
        container::start(&copy, &self.job, diagnostic).map(Worker)
    }
}
fn copy_package(src: &Path, to: &Path, depth: usize, budget: &mut u64) -> io::Result<()> {
    if depth > 80 || !super::win::plain(src)?.is_dir() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        if depth == 0 && entry.file_name() == ".sps-installed.json" {
            continue;
        }
        let target = to.join(entry.file_name());
        if super::win::plain(&entry.path())?.is_dir() {
            fs::create_dir(&target)?;
            copy_package(&entry.path(), &target, depth + 1, budget)?;
        } else {
            let mut f = files::checked(&entry.path())?;
            let len = f.metadata()?.len();
            *budget = budget.checked_sub(len).ok_or(io::ErrorKind::InvalidData)?;
            if io::copy(&mut f, &mut File::create_new(target)?)? != len {
                return Err(io::ErrorKind::InvalidData.into());
            }
        }
    }
    Ok(())
}
pub(crate) fn open_output(path: &Path) -> io::Result<File> {
    files::checked(path)
}
pub(crate) struct Worker(container::Process);
pub(crate) struct Receipt {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}
impl Worker {
    pub(crate) fn poll(&mut self) -> io::Result<Option<Receipt>> {
        Ok(self.0.poll()?.map(|status| Receipt {
            status,
            stdout: vec![],
            stderr: vec![],
        }))
    }
}

pub(crate) fn command(work: &Path, cmd: &str, out: &File) -> io::Result<Worker> {
    container::command(work, cmd, out).map(Worker)
}

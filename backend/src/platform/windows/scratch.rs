use super::files;
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
pub(crate) const PACKAGE: &str = ".stage-sps-v1-";
pub(crate) const JOB: &str = "sps-plugin-";
const RECEIPT: &str = ".sps-temporary-v1";
pub(crate) fn job_base() -> io::Result<PathBuf> {
    files::state_dir("tmp", true)
}
pub(crate) struct Scratch {
    lease: Option<File>,
    dir: Option<tempfile::TempDir>,
}
impl Scratch {
    pub(crate) fn new(base: &Path, prefix: &str) -> io::Result<Self> {
        files::require_private(base)?;
        let dir = tempfile::Builder::new()
            .prefix(prefix)
            .rand_bytes(24)
            .tempdir_in(base)?;
        let mut lease = files::create_private(&dir.path().join(RECEIPT), false)?;
        lease.try_lock()?;
        lease.write_all(dir.path().file_name().unwrap().as_encoded_bytes())?;
        Ok(Self {
            dir: Some(dir),
            lease: Some(lease),
        })
    }
    pub(crate) fn path(&self) -> &Path {
        self.dir.as_ref().expect("live scratch").path()
    }
    fn clean(&mut self) -> io::Result<()> {
        let Some(dir) = self.dir.take() else {
            return Ok(());
        };
        let path = dir.keep();
        let lease = self.lease.take().expect("live scratch");
        release(&path, lease)
    }
    pub(crate) fn close(mut self) -> io::Result<()> {
        self.clean()
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = self.clean();
    }
}
// A terminating process may still hold a handle on Windows. Leave both
// the receipt and the locked parent intact until all children are gone.
fn release(root: &Path, lease: File) -> io::Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_name() == RECEIPT {
            continue;
        }
        if entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    drop(lease);
    fs::remove_file(root.join(RECEIPT))?;
    fs::remove_dir(root)
}
pub(crate) fn recover(base: &Path, prefix: &str) {
    if files::require_private(base).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for e in entries.flatten() {
        let name = e.file_name();
        let Some(id) = name.to_str() else { continue };
        if !id
            .strip_prefix(prefix)
            .is_some_and(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
            || files::require_private(&e.path()).is_err()
        {
            continue;
        }
        let p = e.path().join(RECEIPT);
        if files::read_file(&p, 128).as_deref() != Some(id.as_bytes()) {
            continue;
        }
        let Ok(lease) = files::checked(&p) else {
            continue;
        };
        if lease.try_lock().is_ok() {
            let _ = release(&e.path(), lease);
        }
    }
}

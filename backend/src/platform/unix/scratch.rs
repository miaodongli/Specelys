//! Private staging for package changes and isolated jobs. A process killed
//! mid-write cannot run Drop. On the next start only an unlocked directory with
//! an exact ownership receipt is eligible for removal.
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::Path,
};
use tempfile::TempDir;

pub(crate) fn job_base() -> io::Result<std::path::PathBuf> {
    std::env::temp_dir().canonicalize()
}
pub(crate) const PACKAGE: &str = ".stage-sps-v1-";
pub(crate) const JOB: &str = "sps-plugin-";
const RECEIPT: &str = ".sps-temporary-v1";
const SUFFIX: usize = 24;

pub(crate) struct Scratch {
    dir: Option<TempDir>,
    _lease: File,
}

impl Scratch {
    pub(crate) fn new(base: &Path, prefix: &str) -> io::Result<Self> {
        let dir = tempfile::Builder::new()
            .prefix(prefix)
            .rand_bytes(SUFFIX)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(base)?;
        let lease = File::open(dir.path())?;
        lease.try_lock()?;
        let mut receipt = File::create_new(dir.path().join(RECEIPT))?;
        receipt.write_all(dir.path().file_name().unwrap().as_encoded_bytes())?;
        Ok(Self {
            dir: Some(dir),
            _lease: lease,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        self.dir.as_ref().unwrap().path()
    }

    fn clean(&mut self) -> io::Result<()> {
        if let Some(dir) = self.dir.take() {
            remove(&dir.keep())?;
        }
        Ok(())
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

fn remove(path: &Path) -> io::Result<()> {
    // A terminated worker may have left an inaccessible subdirectory.
    // Repair permissions only inside our leased tree and never follow links.
    let mut pending = vec![path.to_owned()];
    while let Some(dir) = pending.pop() {
        if dir.symlink_metadata()?.is_dir() {
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
            for entry in fs::read_dir(&dir)? {
                let entry = entry?;
                if entry.file_type()?.is_dir() {
                    pending.push(entry.path());
                }
            }
        }
    }
    fs::remove_dir_all(path)
}

fn unlocked(path: &Path, name: &str) -> io::Result<()> {
    let lock = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
        .open(path)?;
    let metadata = lock.metadata()?;
    // SAFETY: geteuid has no preconditions.
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o777 != 0o700 {
        return Ok(());
    }
    lock.try_lock()?;
    let mut bytes = Vec::new();
    let marker = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path.join(RECEIPT))?;
    if !marker.metadata()?.is_file() {
        return Ok(());
    }
    marker.take(128).read_to_end(&mut bytes)?;
    if bytes == name.as_bytes() && path.symlink_metadata()?.ino() == metadata.ino() {
        remove(path)?;
    }
    Ok(())
}
pub(crate) fn recover(base: &Path, prefix: &str) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if let Some(key) = name.to_str()
            && let Some(suffix) = key.strip_prefix(prefix)
            && suffix.len() == SUFFIX
            && suffix.bytes().all(|c| c.is_ascii_alphanumeric())
        {
            let _ = unlocked(&entry.path(), key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn leave_live_unknown_and_unrelated_paths_alone() {
        let base = tempfile::tempdir().unwrap();
        let live = Scratch::new(base.path(), JOB).unwrap();
        let unowned = base.path().join(format!("{JOB}{}", "x".repeat(SUFFIX)));
        fs::create_dir(&unowned).unwrap();
        let gone = base.path().join(format!("{JOB}{}", "y".repeat(SUFFIX)));
        fs::create_dir(&gone).unwrap();
        fs::set_permissions(&gone, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(
            gone.join(RECEIPT),
            gone.file_name().unwrap().as_encoded_bytes(),
        )
        .unwrap();
        recover(base.path(), JOB);
        assert!(live.path().is_dir());
        assert!(unowned.is_dir());
        assert!(!gone.exists());
    }
}

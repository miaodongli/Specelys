//! Files used by the registry and disposable jobs. An existing symlink,
//! special file or hard link cannot stand in for a package, lock or worker.
use std::{
    env,
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

pub(crate) fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}
#[cfg(test)]
pub(crate) fn private_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.nlink() == 1 && m.mode() & 0o077 == 0)
}
pub(crate) fn recover_exchange(_base: &Path) {}
pub(crate) fn state_path() -> Option<PathBuf> {
    let home = PathBuf::from(env::var_os("HOME")?);
    home.is_absolute().then(|| home.join(".specelys"))
}
pub(crate) fn state_dir(name: &str, create: bool) -> io::Result<PathBuf> {
    let base = state_path().ok_or(io::ErrorKind::NotFound)?;
    let dir = base.join(name);
    for part in [&base, &dir] {
        if create
            && let Err(e) = private_dir(part)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        let m = part.symlink_metadata()?;
        // SAFETY: geteuid has no preconditions.
        if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o022 != 0 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(dir)
}
pub(crate) fn private_dir(path: &Path) -> io::Result<()> {
    fs::DirBuilder::new().mode(0o700).create(path)
}
pub(crate) fn require_private(path: &Path) -> io::Result<()> {
    let info = path.symlink_metadata()?;
    // SAFETY: geteuid has no preconditions.
    if info.is_dir()
        && info.mode() & 0o077 == 0
        && info.uid() == unsafe { libc::geteuid() }
        && path.canonicalize()? == path
    {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}
pub(crate) fn create_private(path: &Path, executable: bool) -> io::Result<File> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(if executable { 0o700 } else { 0o600 })
        .open(path)
}
pub(crate) fn lock_file(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let m = file.metadata()?;
    if !m.is_file() || m.nlink() != 1 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}
pub(crate) fn executable(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.nlink() == 1 && m.permissions().mode() & 0o100 != 0)
}
// Do not execute a package to discover its target. A script can depend on
// additional runtimes, so only its launcher format is verified here.
pub(crate) fn worker_identity(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.mode() & 0o100 == 0 || meta.len() > 1 << 30 {
        return None;
    }
    let mut buf = [0u8; 65536];
    let first = usize::try_from(meta.len().min(256)).ok()?;
    file.read_exact(&mut buf[..first]).ok()?;
    let header = &buf[..first];
    if header.starts_with(b"#!") {
        let line = header[2..].split(|&x| x == b'\n').next()?;
        let interpreter = std::str::from_utf8(line)
            .ok()?
            .split_ascii_whitespace()
            .next()?;
        if !interpreter.starts_with('/') || line.contains(&b'\r') {
            return None;
        }
    } else if !native_header(header) {
        return None;
    }
    let mut hash = Sha256::new();
    hash.update(header);
    let mut left = meta.len() - first as u64;
    while left > 0 {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            return None;
        }
        left = left.checked_sub(n as u64)?;
        hash.update(&buf[..n]);
    }
    if file.read(&mut buf[..1]).ok()? != 0 {
        return None;
    }
    Some(hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
#[cfg(target_os = "linux")]
fn native_header(header: &[u8]) -> bool {
    header.len() >= 64
        && header.starts_with(b"\x7fELF\x02\x01\x01")
        && header[18..20] == 62u16.to_le_bytes()
        && matches!(u16::from_le_bytes([header[16], header[17]]), 2 | 3)
}
#[cfg(target_os = "macos")]
fn native_header(header: &[u8]) -> bool {
    header.len() >= 32
        && header.starts_with(b"\xcf\xfa\xed\xfe\x0c\x00\x00\x01")
        && header[12..16] == 2u32.to_le_bytes()
}
pub(crate) fn nonce() -> io::Result<[u8; 16]> {
    let mut bytes = [0; 16];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes)
}
pub(crate) fn read_file(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let m = file.metadata().ok()?;
    if !m.is_file() || m.nlink() != 1 || m.len() == 0 || m.len() > limit {
        return None;
    }
    let mut bytes = Vec::with_capacity(m.len() as usize);
    file.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 == m.len()).then_some(bytes)
}
// Both directories are on the registry filesystem. Never leave an absent/unpacked
// version at the active path, including if the service is interrupted.
pub(crate) fn exchange(temp: &Path, dir: &Path, update: bool) -> io::Result<()> {
    let a = CString::new(temp.as_os_str().as_encoded_bytes())
        .map_err(|_| io::ErrorKind::InvalidInput)?;
    let b = CString::new(dir.as_os_str().as_encoded_bytes())
        .map_err(|_| io::ErrorKind::InvalidInput)?;
    #[cfg(target_os = "linux")]
    let mode = if update {
        libc::RENAME_EXCHANGE
    } else {
        libc::RENAME_NOREPLACE
    };
    #[cfg(target_os = "macos")]
    let mode = if update {
        libc::RENAME_SWAP
    } else {
        libc::RENAME_EXCL
    };
    #[cfg(target_os = "macos")]
    // SAFETY: both arguments refer to live CStrings, flags are the Darwin rename API constants.
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), mode) } != 0 {
        return Err(io::Error::last_os_error());
    }
    #[cfg(target_os = "linux")]
    // SAFETY: the two nul-terminated paths stay alive throughout the syscall.
    if unsafe { libc::renameat2(libc::AT_FDCWD, a.as_ptr(), libc::AT_FDCWD, b.as_ptr(), mode) } != 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_replace_and_exchange_preserve_active_package() {
        let temp = tempfile::tempdir().unwrap();
        let old = temp.path().join("old");
        let new = temp.path().join("new");
        for (dir, name) in [(&old, b"one"), (&new, b"two")] {
            private_dir(dir).unwrap();
            fs::write(dir.join("test"), name).unwrap();
        }
        assert!(exchange(&new, &old, false).is_err());
        assert_eq!(read_file(&old.join("test"), 10).unwrap(), b"one");
        exchange(&new, &old, true).unwrap();
        assert_eq!(read_file(&old.join("test"), 10).unwrap(), b"two");
        assert_eq!(read_file(&new.join("test"), 10).unwrap(), b"one");
    }
    #[test]
    fn links_cannot_supply_the_lock_or_executable() {
        let dir = tempfile::tempdir().unwrap();
        let regular = dir.path().join("worker");
        let linked = dir.path().join("symlink");
        let alias = dir.path().join("alias");
        create_private(&regular, true).unwrap();
        assert!(executable(&regular));
        std::os::unix::fs::symlink(&regular, &linked).unwrap();
        fs::hard_link(&regular, &alias).unwrap();
        for entry in [&linked, &alias] {
            assert!(!executable(entry));
            assert!(lock_file(entry).is_err());
        }
    }
}

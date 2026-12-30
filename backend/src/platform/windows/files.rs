use super::win;
pub(crate) use super::win::private_dir;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Security::Cryptography::{BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom},
    Storage::FileSystem::*,
};

pub(crate) fn state_path() -> Option<PathBuf> {
    let home = PathBuf::from(env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"))?);
    home.is_absolute().then(|| home.join(".specelys"))
}
pub(crate) fn state_dir(name: &str, create: bool) -> io::Result<PathBuf> {
    let base = state_path().ok_or(io::ErrorKind::NotFound)?;
    let dir = base.join(name);
    for d in [&base, &dir] {
        if create
            && let Err(e) = private_dir(d)
            && e.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e);
        }
        require_private(d)?;
    }
    Ok(dir)
}
pub(crate) fn require_private(path: &Path) -> io::Result<()> {
    if !win::plain(path)?.is_dir() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    win::require_private(path)
}
pub(crate) fn create_private(path: &Path, _executable: bool) -> io::Result<File> {
    OpenOptions::new().write(true).create_new(true).open(path)
}
pub(crate) fn lock_file(path: &Path) -> io::Result<File> {
    let f = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    win::verify_file(&f)?;
    Ok(f)
}
pub(crate) fn checked(path: &Path) -> io::Result<File> {
    win::plain(path)?;
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    win::verify_file(&f)?;
    Ok(f)
}
pub(crate) fn executable(path: &Path) -> bool {
    checked(path).is_ok()
}
pub(crate) fn read_file(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let f = checked(path).ok()?;
    let len = f.metadata().ok()?.len();
    if len == 0 || len > limit {
        return None;
    }
    let mut data = Vec::with_capacity(len as usize);
    f.take(limit + 1).read_to_end(&mut data).ok()?;
    (data.len() == len as usize).then_some(data)
}
// A Windows worker is a PE32+ x64 executable. Never pass an arbitrary script
// to a system interpreter or execute the entry point to identify its target.
pub(crate) fn worker_identity(path: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut f = checked(path).ok()?;
    let size = f.metadata().ok()?.len();
    let mut header = [0u8; 64];
    f.read_exact(&mut header).ok()?;
    if &header[..2] != b"MZ" || size > 1 << 30 {
        return None;
    }
    let offset = u32::from_le_bytes(header[60..64].try_into().ok()?);
    f.seek(SeekFrom::Start(offset.into())).ok()?;
    f.read_exact(&mut header).ok()?;
    if &header[..6] != b"PE\0\0\x64\x86" || header[23] & 0x20 != 0 || &header[24..26] != b"\x0b\x02"
    {
        return None;
    }
    f.rewind().ok()?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    let mut left = size;
    loop {
        let n = f.read(&mut buffer).ok()?;
        if n == 0 {
            break;
        }
        left = left.checked_sub(n as u64)?;
        hash.update(&buffer[..n]);
    }
    (left == 0).then(|| hash.finalize().iter().map(|b| format!("{b:02x}")).collect())
}
pub(crate) fn nonce() -> io::Result<[u8; 16]> {
    let mut bytes = [0; 16];
    // SAFETY: system random provider writes exactly the supplied slice.
    let code = unsafe {
        BCryptGenRandom(
            null_mut(),
            bytes.as_mut_ptr(),
            16,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if code < 0 {
        return Err(io::Error::other("secure nonce unavailable"));
    }
    Ok(bytes)
}
pub(crate) fn sync_dir(dir: &Path) -> io::Result<()> {
    // Windows doesn't support fsync on directory handles. Each staged file
    // is flushed before publishing. Never try opening a directory as a file.
    win::plain(dir)?
        .is_dir()
        .then_some(())
        .ok_or(io::ErrorKind::InvalidData.into())
}
#[cfg(test)]
pub(crate) fn private_file(path: &Path) -> bool {
    checked(path).is_ok() && win::require_private(path).is_ok()
}
fn move_new(from: &Path, to: &Path) -> io::Result<()> {
    // SAFETY: both names are live NUL-terminated buffers. Omit REPLACE_EXISTING.
    unsafe {
        win::check(MoveFileExW(
            win::wide(from).as_ptr(),
            win::wide(to).as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        ))
    }
}
// NTFS has no rename-exchange for directories. Keep the old generation
// recoverable at a deterministic location outside the disposable staging tree.
// All mutations hold the per-id exclusive lock; a crash is recovered on startup.
const PREVIOUS: &str = ".previous-sps-v1-";
pub(crate) fn exchange(temp: &Path, dir: &Path, update: bool) -> io::Result<()> {
    if !update {
        return move_new(temp, dir);
    }
    let id = dir
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let previous = dir.with_file_name(format!("{PREVIOUS}{id}"));
    move_new(dir, &previous)?;
    if let Err(e) = move_new(temp, dir) {
        move_new(&previous, dir)?;
        return Err(e);
    }
    let _ = move_new(&previous, temp);
    Ok(())
}
pub(crate) fn recover_exchange(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for e in entries.flatten() {
        let name = e.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_prefix(PREVIOUS)) else {
            continue;
        };
        if !id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
            || id.len() > 64
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_".contains(&b))
        {
            continue;
        }
        let Ok(lock) = lock_file(&base.join(format!(".{id}.lock"))) else {
            continue;
        };
        if lock.try_lock().is_err() || require_private(&e.path()).is_err() {
            continue;
        }
        let Some(bytes) = read_file(&e.path().join(".sps-installed.json"), 32 << 10) else {
            continue;
        };
        if !serde_json::from_slice::<serde_json::Value>(&bytes).is_ok_and(|v| v["id"] == id) {
            continue;
        }
        let active = base.join(id);
        if !active.exists() {
            let _ = move_new(&e.path(), &active);
        } else if require_private(&active).is_ok()
            && checked(&active.join(".sps-installed.json")).is_ok()
        {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

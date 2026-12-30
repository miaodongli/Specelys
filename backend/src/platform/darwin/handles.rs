use crate::error;
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use security_framework::{base::Error as KeychainError, os::macos::keychain::SecKeychain};
use std::{
    ffi::{CStr, CString},
    io,
};

fn part(name: String) -> napi::Result<CString> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') {
        return Err(error(io::ErrorKind::InvalidInput.into()));
    }
    CString::new(name).map_err(|_| error(io::ErrorKind::InvalidInput.into()))
}
#[napi]
pub fn path_of(fd: i32) -> napi::Result<String> {
    let mut buf = [0i8; libc::PATH_MAX as usize];
    // SAFETY: F_GETPATH fills an array of PATH_MAX bytes on success.
    unsafe {
        if libc::fcntl(fd, libc::F_GETPATH, buf.as_mut_ptr()) < 0 {
            return Err(error(io::Error::last_os_error()));
        }
        CStr::from_ptr(buf.as_ptr())
            .to_str()
            .map(str::to_owned)
            .map_err(|_| error(io::ErrorKind::InvalidData.into()))
    }
}
#[napi]
pub fn open_at(fd: i32, name: String, op: u32) -> napi::Result<i32> {
    let name = part(name)?;
    let flags = libc::O_CLOEXEC
        | libc::O_NOFOLLOW
        | libc::O_NONBLOCK
        | match op {
            0 => libc::O_RDONLY,
            1 => libc::O_RDONLY | libc::O_DIRECTORY,
            2 => libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL,
            _ => return Err(error(io::ErrorKind::InvalidInput.into())),
        };
    // SAFETY: validated single component and mode for creation. JS closes the returned descriptor.
    let out = unsafe { libc::openat(fd, name.as_ptr(), flags, 0o600i32) };
    if out < 0 {
        return Err(error(io::Error::last_os_error()));
    }
    Ok(out)
}
#[napi]
pub fn change_at(fd: i32, from: String, to: String, action: u32) -> napi::Result<()> {
    let from = part(from)?;
    // SAFETY: every path is a single NUL-terminated component in the pinned directory.
    let ret = unsafe {
        match action {
            0 => libc::unlinkat(fd, from.as_ptr(), 0),
            1 => libc::mkdirat(fd, from.as_ptr(), 0o700),
            2 | 3 => libc::renameatx_np(
                fd,
                from.as_ptr(),
                fd,
                part(to)?.as_ptr(),
                if action == 3 { libc::RENAME_EXCL } else { 0 },
            ),
            _ => return Err(error(io::ErrorKind::InvalidInput.into())),
        }
    };
    if ret == 0
        || (action == 1 && io::Error::last_os_error().kind() == io::ErrorKind::AlreadyExists)
    {
        return Ok(());
    }
    Err(error(io::Error::last_os_error()))
}

// Caller serializes the first write with a private OS file lock. Only the
// random wrapping key goes in Keychain, never a provider token or project.
#[napi]
pub fn wrapping_key(id: String, create: bool, random: Buffer) -> napi::Result<Buffer> {
    let service = "org.specelys.connections.v1";
    if random.len() != 32 || id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(error(io::ErrorKind::InvalidInput.into()));
    }
    // Only use the current user's default keychain. Never search all
    // configured keychains, update an item on a lookup error, or leave a
    // headless HTTP request waiting indefinitely for an OS prompt. Denied
    // access still fails; the caller can unlock the keychain and retry.
    let failure = |op: &str, e: KeychainError| {
        napi::Error::from_reason(format!("keychain {op} ({})", e.code()))
    };
    let _no_dialog =
        if SecKeychain::user_interaction_allowed().map_err(|e| failure("interaction state", e))? {
            Some(
                SecKeychain::disable_user_interaction()
                    .map_err(|e| failure("noninteractive access", e))?,
            )
        } else {
            None
        };
    let store = SecKeychain::default().map_err(|e| failure("default", e))?;
    match store.find_generic_password(service, &id) {
        Ok((key, _)) if key.len() == 32 => Ok(Buffer::from(key.as_ref().to_vec())),
        Ok(_) => Err(error(io::ErrorKind::InvalidData.into())),
        Err(e) if create && e.code() == -25300 => {
            store
                .add_generic_password(service, &id, &random)
                .map_err(|e| failure("add", e))?;
            Ok(random)
        }
        Err(e) => Err(failure("lookup", e)),
    }
}

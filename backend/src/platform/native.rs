//! Small N-API binding for OS operations node:fs cannot express. This library
//! is loaded only by the trusted host; no object is exposed to a renderer.
#![cfg(any(windows, target_os = "macos"))]
#[cfg(windows)]
#[path = "windows/handles.rs"]
mod handles;
#[cfg(target_os = "macos")]
#[path = "darwin/handles.rs"]
mod handles;
#[cfg(windows)]
mod win;

use napi_derive::napi;
use std::{
    fs::{File, OpenOptions},
    io, thread,
    time::{Duration, Instant},
};

fn error(e: io::Error) -> napi::Error {
    napi::Error::from_reason(format!("native file operation failed ({:?})", e.kind()))
}
#[napi]
pub struct Lease(Option<File>);
#[napi]
impl Lease {
    #[napi]
    pub fn close(&mut self) {
        self.0.take();
    }
}
#[napi]
pub fn lock(path: String) -> napi::Result<Lease> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .mode(0o600);
    }
    let file = options.open(path).map_err(error)?;
    #[cfg(windows)]
    win::verify_file(&file).map_err(error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let st = file.metadata().map_err(error)?;
        if !st.is_file() || st.nlink() != 1 || st.mode() & 0o077 != 0 {
            return Err(error(io::ErrorKind::PermissionDenied.into()));
        }
    }
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Lease(Some(file))),
            Err(std::fs::TryLockError::WouldBlock) if Instant::now() < until => {
                thread::sleep(Duration::from_millis(10))
            }
            Err(e) => return Err(error(e.into())),
        }
    }
}

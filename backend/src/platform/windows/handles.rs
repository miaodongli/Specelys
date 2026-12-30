use crate::{Lease, error, win};
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use std::{
    fs::OpenOptions,
    io,
    os::windows::fs::OpenOptionsExt,
    path::Path,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{Security::Cryptography::*, Storage::FileSystem::*};
#[napi]
pub fn system_directory() -> napi::Result<String> {
    Ok(win::system_root()
        .map_err(error)?
        .join("System32")
        .to_string_lossy()
        .into_owned())
}
#[napi]
pub fn local_drives() -> Vec<String> {
    // Enumerate drive letters only; do not touch network shares or probe media.
    let mask = unsafe { GetLogicalDrives() };
    (0..26)
        .filter_map(|i| {
            if mask & (1 << i) == 0 {
                return None;
            }
            let dir = format!("{}:\\", (b'A' + i) as char);
            // DRIVE_FIXED. Remote, unknown or removable volumes are not eligible.
            (unsafe { GetDriveTypeW(win::wide(&dir).as_ptr()) } == 3).then_some(dir)
        })
        .collect()
}
#[napi]
pub fn ensure_private(path: String, create: bool) -> napi::Result<()> {
    let dir = Path::new(&path);
    if create
        && let Err(e) = win::private_dir(dir)
        && e.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(error(e));
    }
    win::require_private(dir).map_err(error)
}
#[napi]
pub fn verify_database(path: String) -> napi::Result<()> {
    let file = Path::new(&path);
    if file.file_name().and_then(|v| v.to_str()) != Some("library.sqlite") {
        return Err(error(io::ErrorKind::InvalidInput.into()));
    }
    win::private_file(file, false).map_err(error)?;
    for suffix in ["-journal", "-wal", "-shm"] {
        win::private_file(Path::new(&format!("{path}{suffix}")), true).map_err(error)?;
    }
    Ok(())
}
#[napi]
pub fn pin(path: String, directory: bool) -> napi::Result<Lease> {
    let path = Path::new(&path);
    let meta = win::plain(path).map_err(error)?;
    if meta.is_dir() != directory {
        return Err(error(io::ErrorKind::InvalidData.into()));
    }
    // While retained, this handle prevents rename, junction replacement and
    // deletion. Directory ancestors are held until the final handle is closed.
    let mut opts = OpenOptions::new();
    opts.read(true)
        .share_mode(FILE_SHARE_READ | if directory { FILE_SHARE_WRITE } else { 0 })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    if directory {
        opts.access_mode(FILE_READ_ATTRIBUTES);
    }
    let file = opts.open(path).map_err(error)?;
    use std::os::windows::fs::MetadataExt;
    let st = file.metadata().map_err(error)?;
    if st.is_dir() != directory || st.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(error(io::ErrorKind::PermissionDenied.into()));
    }
    if !directory {
        win::verify_file(&file).map_err(error)?
    }
    Ok(Lease(Some(file)))
}
#[napi]
pub fn protect(data: Buffer, context: Buffer, encrypt: bool) -> napi::Result<Buffer> {
    let blob = |v: &[u8]| CRYPT_INTEGER_BLOB {
        cbData: v.len() as u32,
        pbData: v.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB::default();
    // SAFETY: Current-user DPAPI consumes the input buffers synchronously. No
    // token appears in the command line, environment or plaintext files.
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &blob(&data),
                null(),
                &blob(&context),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &blob(&data),
                null_mut(),
                &blob(&context),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        win::check(ok).map_err(error)?;
        let _free = win::Local(out.pbData.cast());
        if out.cbData == 0 || out.pbData.is_null() {
            return Err(error(io::ErrorKind::InvalidData.into()));
        }
        let result = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let copy = Buffer::from(result.to_vec());
        result.fill(0);
        Ok(copy)
    }
}

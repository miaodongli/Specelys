//! Win32 security descriptors for the private application tree. Never edit
//! ACLs in a selected project, installed plugin or a parent temp directory.
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File},
    io,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::MetadataExt,
        io::{FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::{HANDLE, LocalFree},
    Security::{Authorization::*, *},
    Storage::FileSystem::{CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT},
    System::{
        SystemInformation::GetSystemWindowsDirectoryW,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

pub fn wide(s: impl AsRef<OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(Some(0)).collect()
}
pub fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
pub fn status(code: u32) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}
pub fn system_root() -> io::Result<PathBuf> {
    let mut buffer = [0u16; 32768];
    // SAFETY: buffer capacity is passed in UTF-16 code units.
    let n =
        unsafe { GetSystemWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if n == 0 || n >= buffer.len() {
        return Err(io::Error::last_os_error());
    }
    Ok(OsString::from_wide(&buffer[..n]).into())
}
pub struct Local(pub *mut std::ffi::c_void);
impl Drop for Local {
    fn drop(&mut self) {
        // SAFETY: only holds Win32 buffers allocated by the LocalAlloc family.
        unsafe {
            LocalFree(self.0);
        }
    }
}
pub fn sid_text(sid: PSID) -> io::Result<String> {
    let mut text = null_mut();
    // SAFETY: sid is borrowed from a live token or an allocated AppContainer SID.
    unsafe {
        check(ConvertSidToStringSidW(sid, &mut text))?;
        let _free = Local(text.cast());
        let mut len = 0;
        while *text.add(len) != 0 {
            len += 1
        }
        Ok(String::from_utf16_lossy(std::slice::from_raw_parts(
            text, len,
        )))
    }
}

pub fn current_sid() -> io::Result<String> {
    let mut token: HANDLE = null_mut();
    // SAFETY: TOKEN_USER (with a SID) fits in this word-aligned buffer.
    unsafe {
        check(OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_QUERY,
            &mut token,
        ))?;
        let _close = OwnedHandle::from_raw_handle(token);
        let mut buf = [0usize; 128];
        let mut bytes = 0;
        check(GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr().cast(),
            size_of_val(&buf) as u32,
            &mut bytes,
        ))?;
        sid_text((*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid)
    }
}
pub fn descriptor(extra: &str, label: &str) -> io::Result<Local> {
    let sddl = wide(format!(
        "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;{}){extra}{label}",
        current_sid()?
    ));
    let mut sd = null_mut();
    // SAFETY: NUL-terminated SDDL, result is owned by Local.
    unsafe {
        check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            1,
            &mut sd,
            null_mut(),
        ))?;
    }
    Ok(Local(sd))
}
pub fn private_dir(path: &Path) -> io::Result<()> {
    let desc = descriptor("", "")?;
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: desc.0,
        bInheritHandle: 0,
    };
    // SAFETY: the descriptor stays live until CreateDirectoryW returns.
    unsafe { check(CreateDirectoryW(wide(path).as_ptr(), &sa)) }
}
pub fn plain(path: &Path) -> io::Result<fs::Metadata> {
    let m = path.symlink_metadata()?;
    if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(m)
}
pub fn require_private(path: &Path) -> io::Result<()> {
    if plain(path)?.is_file() {
        return private_file(path, false);
    }
    verify_acl(AccessTarget::Path(path))
}

enum AccessTarget<'a> {
    Path(&'a Path),
    File(&'a File),
}

fn verify_acl(target: AccessTarget<'_>) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    let user = current_sid()?;
    let mut sd = null_mut();
    let mut acl = null_mut();
    let mut owner = null_mut();
    let denied = || io::Error::from(io::ErrorKind::PermissionDenied);
    // SAFETY: the file handle and UTF-16 buffer outlive the respective call.
    // The returned descriptor owns the ACL, the SID and the ACE buffers.
    unsafe {
        let flags = DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION;
        status(match target {
            AccessTarget::Path(path) => GetNamedSecurityInfoW(
                wide(path).as_ptr(),
                SE_FILE_OBJECT,
                flags,
                &mut owner,
                null_mut(),
                &mut acl,
                null_mut(),
                &mut sd,
            ),
            AccessTarget::File(file) => GetSecurityInfo(
                file.as_raw_handle(),
                SE_FILE_OBJECT,
                flags,
                &mut owner,
                null_mut(),
                &mut acl,
                null_mut(),
                &mut sd,
            ),
        })?;
        let _free = Local(sd);
        if acl.is_null()
            || owner.is_null()
            || (sid_text(owner)? != user && IsWellKnownSid(owner, WinBuiltinAdministratorsSid) == 0)
        {
            return Err(denied());
        }
        let mut mine = false;
        for i in 0..(*acl).AceCount {
            let mut ptr = null_mut();
            check(GetAce(acl, i.into(), &mut ptr))?;
            let ace = ptr.cast::<ACCESS_ALLOWED_ACE>();
            if (*ace).Header.AceType != 0 {
                return Err(denied());
            }
            let sid = std::ptr::addr_of_mut!((*ace).SidStart).cast();
            if sid_text(sid)? == user {
                mine = true
            } else if IsWellKnownSid(sid, WinLocalSystemSid) == 0 {
                return Err(denied());
            }
        }
        if !mine {
            return Err(denied());
        }
    }
    Ok(())
}
pub fn verify_file(file: &File) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the borrowed file remains open throughout the call.
    unsafe { check(GetFileInformationByHandle(file.as_raw_handle(), &mut info))? }
    if !file.metadata()?.is_file()
        || info.nNumberOfLinks != 1
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(())
}

// SQLite deletes rollback journals as part of commit. Verify type, link count,
// reparse status and DACL on one open file without blocking writers or deletes.
// Only an absent optional sidecar may be skipped. A pending delete may briefly
// reject an open or report zero links, so retry the check, never a transaction.
pub fn private_file(path: &Path, optional: bool) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, READ_CONTROL,
    };
    for attempt in 0..=6 {
        let opened = fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES | READ_CONTROL)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path);
        let result = match opened {
            Err(e) if optional && e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => Err(e),
            Ok(file) => verify_file(&file).and_then(|()| verify_acl(AccessTarget::File(&file))),
        };
        if result.is_ok() || !optional || attempt == 6 {
            return result;
        }
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
    unreachable!()
}

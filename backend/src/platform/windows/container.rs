//! Low-privilege AppContainer with no capabilities. The job is attached at
//! creation, so not even an early child can outlive cancellation or SPS.
use crate::platform::{files, win};
use std::{
    io,
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::ExitStatusExt,
    },
    path::Path,
    process::ExitStatus,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{HANDLE_FLAG_INHERIT, SetHandleInformation, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Security::{
        Authorization::*,
        Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        *,
    },
    System::{JobObjects::*, Threading::*},
};

struct Profile(Vec<u16>);
impl Drop for Profile {
    fn drop(&mut self) {
        // SAFETY: this is an ephemeral profile allocated by this process only.
        unsafe {
            DeleteAppContainerProfile(self.0.as_ptr());
        }
    }
}
struct ContainerSid(PSID);
impl Drop for ContainerSid {
    fn drop(&mut self) {
        // SAFETY: CreateAppContainerProfile transfers ownership.
        unsafe {
            FreeSid(self.0);
        }
    }
}
fn grant(dir: &Path, sid: &str, write: bool) -> io::Result<()> {
    // The enclosing directory and the host's registration remain private.
    let rights = if write { "0x1301bf" } else { "FRFX" };
    let label = if write { "S:(ML;OICI;NW;;;LW)" } else { "" };
    let sd = win::descriptor(&format!("(A;OICI;{rights};;;{sid})"), label)?;
    let mut dacl = null_mut();
    let mut sacl = null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    let mut flags = DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
    // SAFETY: all ACL pointers refer to sd, kept alive throughout the call.
    unsafe {
        win::check(GetSecurityDescriptorDacl(
            sd.0,
            &mut present,
            &mut dacl,
            &mut defaulted,
        ))?;
        if dacl.is_null() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if write {
            win::check(GetSecurityDescriptorSacl(
                sd.0,
                &mut present,
                &mut sacl,
                &mut defaulted,
            ))?;
            if sacl.is_null() {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            flags |= LABEL_SECURITY_INFORMATION;
        }
        win::status(SetNamedSecurityInfoW(
            win::wide(dir).as_ptr(),
            SE_FILE_OBJECT,
            flags,
            null_mut(),
            null_mut(),
            dacl,
            sacl,
        ))
    }
}

struct Attributes(Vec<usize>);
impl Attributes {
    fn as_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
    fn new(count: u32) -> io::Result<Self> {
        let mut bytes = 0;
        // SAFETY: the first call requests required capacity only. The second
        // initializes word-aligned memory whose address is stable until Drop.
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), count, 0, &mut bytes);
            if bytes == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut buffer = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            win::check(InitializeProcThreadAttributeList(
                buffer.as_mut_ptr().cast(),
                count,
                0,
                &mut bytes,
            ))?;
            Ok(Self(buffer))
        }
    }
    // The caller must keep each value alive through CreateProcessW.
    unsafe fn add<T>(&mut self, key: u32, value: &T) -> io::Result<()> {
        unsafe {
            win::check(UpdateProcThreadAttribute(
                self.as_ptr(),
                0,
                key as usize,
                std::ptr::from_ref(value).cast(),
                size_of::<T>(),
                null_mut(),
                null(),
            ))
        }
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: this vector holds an initialized attribute list.
        unsafe { DeleteProcThreadAttributeList(self.as_ptr()) }
    }
}
pub struct Process {
    process: OwnedHandle,
    job: OwnedHandle,
    _profile: Profile,
}
pub fn start(plugin: &Path, work: &Path, diagnostic: bool) -> io::Result<Process> {
    launch(Some(plugin), work, None, diagnostic)
}
fn check_projected_tree(work: &Path) -> io::Result<()> {
    let mut dirs = vec![work.to_owned()];
    while let Some(dir) = dirs.pop() {
        if !win::plain(&dir)?.is_dir() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        for child in std::fs::read_dir(dir)? {
            let path = child?.path();
            if win::plain(&path)?.is_dir() {
                dirs.push(path);
            } else {
                files::checked(&path)?;
            }
        }
    }
    Ok(())
}
pub fn command(work: &Path, cmd: &str, out: &std::fs::File) -> io::Result<Process> {
    check_projected_tree(work)?;
    // cmd.exe treats even an extended local path as a UNC current directory.
    // Never silently fall back to a system directory.
    let actual = work.canonicalize()?;
    let text = actual.to_str().ok_or(io::ErrorKind::InvalidData)?;
    let normal = std::path::Path::new(text.strip_prefix(r"\\?\").unwrap_or(text));
    if normal.as_os_str().len() >= 248
        || normal.canonicalize()? != actual
        || !matches!(normal.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    launch(None, normal, Some((cmd, out)), false)
}
fn launch(
    plugin: Option<&Path>,
    work: &Path,
    shell: Option<(&str, &std::fs::File)>,
    diagnostic: bool,
) -> io::Result<Process> {
    let name = win::wide(format!(
        "Specelys.Task.{:032x}",
        u128::from_le_bytes(files::nonce()?)
    ));
    let mut sid = null_mut();
    // SAFETY: UTF-16 strings, buffers and descriptors live through CreateProcessW.
    // Never reuse an existing profile or create any network or loopback exemption.
    unsafe {
        let hr = CreateAppContainerProfile(
            name.as_ptr(),
            name.as_ptr(),
            name.as_ptr(),
            null(),
            0,
            &mut sid,
        );
        if hr < 0 {
            return Err(io::Error::from_raw_os_error(hr));
        }
        let profile = Profile(name);
        let sid = ContainerSid(sid);
        let text = win::sid_text(sid.0)?;
        if let Some(dir) = plugin {
            grant(dir, &text, false)
                .map_err(|e| io::Error::other(format!("read-only DACL: {e}")))?;
        }
        grant(work, &text, true).map_err(|e| io::Error::other(format!("workspace DACL: {e}")))?;
        let handle = CreateJobObjectW(null(), null());
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(handle);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags =
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
        info.BasicLimitInformation.ActiveProcessLimit = 32;
        win::check(SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&info).cast(),
            size_of_val(&info) as u32,
        ))?;
        let security = SECURITY_CAPABILITIES {
            AppContainerSid: sid.0,
            Capabilities: null_mut(),
            CapabilityCount: 0,
            Reserved: 0,
        };
        let opt_out = 1u32;
        let mut attributes = Attributes::new(if shell.is_some() { 4 } else { 3 })?;
        attributes
            .add(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &security)
            .map_err(|e| io::Error::other(format!("AppContainer attributes: {e}")))?;
        attributes
            .add(PROC_THREAD_ATTRIBUTE_JOB_LIST, &handle)
            .map_err(|e| io::Error::other(format!("job list: {e}")))?;
        // PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY: opt out
        // of the broad default ALL APPLICATION PACKAGES ACL.
        attributes
            .add(0x0002000f, &opt_out)
            .map_err(|e| io::Error::other(format!("LPAC: {e}")))?;
        let mut startup = STARTUPINFOEXW::default();
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.lpAttributeList = attributes.as_ptr();
        let mut result = PROCESS_INFORMATION::default();
        let system = win::system_root()?;
        let executable = match plugin {
            Some(p) => p.join("run.exe"),
            None => system.join("System32").join("cmd.exe"),
        };
        let io;
        let inherited;
        if let Some((_, out)) = shell {
            io = [std::fs::File::open("NUL")?, out.try_clone()?];
            inherited = io.each_ref().map(|f| f.as_raw_handle());
            for handle in inherited {
                win::check(SetHandleInformation(
                    handle,
                    HANDLE_FLAG_INHERIT,
                    HANDLE_FLAG_INHERIT,
                ))?;
            }
            attributes.add(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, &inherited)?;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = inherited[0];
            startup.StartupInfo.hStdOutput = inherited[1];
            startup.StartupInfo.hStdError = inherited[1];
        }
        // CreateProcessW resolves AppContainer storage using LOCALAPPDATA.
        // This location is not an ACL grant; the child only gets its own profile.
        let local = std::env::var_os("LOCALAPPDATA").ok_or(io::ErrorKind::NotFound)?;
        let env = win::wide(format!(
            "HOME={0}\\home\0LOCALAPPDATA={2}\0PATH={1}\\System32\0PYTHONDONTWRITEBYTECODE=1\0PYTHONUTF8=1\0SystemRoot={1}\0TEMP={0}\\tmp\0TMP={0}\\tmp\0USERPROFILE={0}\\home\0",
            work.display(),
            system.display(),
            Path::new(&local).display()
        ));
        let mut command = win::wide(match shell {
            Some((cmd, _)) => format!("\"{}\" /D /S /V:OFF /C \"{}\"", executable.display(), cmd),
            None if diagnostic => format!("\"{}\" --sps-check-guest", executable.display()),
            None => format!("\"{}\"", executable.display()),
        });
        win::check(CreateProcessW(
            win::wide(&executable).as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            shell.is_some() as i32,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            env.as_ptr().cast(),
            win::wide(work).as_ptr(),
            &startup.StartupInfo,
            &mut result,
        ))
        .map_err(|e| io::Error::other(format!("AppContainer launch: {e}")))?;
        drop(OwnedHandle::from_raw_handle(result.hThread));
        Ok(Process {
            process: OwnedHandle::from_raw_handle(result.hProcess),
            job,
            _profile: profile,
        })
    }
}
impl Process {
    pub fn poll(&self) -> io::Result<Option<ExitStatus>> {
        // SAFETY: handles are uniquely owned and remain open for all calls.
        unsafe {
            match WaitForSingleObject(self.process.as_raw_handle(), 0) {
                WAIT_TIMEOUT => Ok(None),
                WAIT_OBJECT_0 => {
                    let mut code = 0;
                    win::check(GetExitCodeProcess(self.process.as_raw_handle(), &mut code))?;
                    Ok(Some(ExitStatus::from_raw(code)))
                }
                _ => Err(io::Error::last_os_error()),
            }
        }
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: terminate the entire owned job before inspecting the output.
        unsafe {
            TerminateJobObject(self.job.as_raw_handle(), 1);
            WaitForSingleObject(self.process.as_raw_handle(), 3000);
        }
    }
}

//! An explicit 'sps doctor' starts a copy of the verified service in the same
//! sandbox as a worker. No user plugin, account, provider or project is needed.
use super::{files, worker::Workspace};
use std::{
    fs, io,
    net::{TcpListener, TcpStream},
    time::{Duration, Instant},
};
const PROBE: &str = "--sps-check-guest";

#[cfg(windows)]
fn sockets_denied() -> bool {
    use windows_sys::Win32::Networking::WinSock::*;
    // Under LPAC even Winsock initialization can be denied. Verify that a
    // socket cannot actually be obtained before treating this as isolation.
    // SAFETY: WSADATA is supplied by windows-sys; no external address is used.
    unsafe {
        let mut info = WSADATA::default();
        if WSAStartup(0x202, &mut info) == 0 {
            return false;
        }
        let handle = socket(AF_INET as i32, SOCK_STREAM, IPPROTO_TCP);
        if handle != INVALID_SOCKET {
            closesocket(handle);
            return false;
        }
        matches!(
            WSAGetLastError(),
            WSANOTINITIALISED | WSAEACCES | WSASYSNOTREADY
        )
    }
}
#[cfg(unix)]
fn sockets_denied() -> bool {
    false
}
fn reject() -> io::Error {
    io::ErrorKind::PermissionDenied.into()
}

pub(crate) fn run() -> io::Result<bool> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(PROBE)) {
        let port = fs::read_to_string("probe-port")?
            .parse::<u16>()
            .map_err(|_| reject())?;
        if fs::read("../not-delivered").is_ok()
            || fs::read("input-0")? != b"local"
            || (!sockets_denied()
                && TcpStream::connect_timeout(
                    &([127, 0, 0, 1], port).into(),
                    Duration::from_secs(2),
                )
                .is_ok())
        {
            return Err(reject());
        }
        fs::File::create_new("checked")?;
        return Ok(true);
    }
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new("--sps-doctor")) {
        return Ok(false);
    }
    let tmp = tempfile::tempdir_in(super::scratch::job_base()?)?;
    let dir = tmp.path().canonicalize()?;
    let path = dir.join("run");
    fs::copy(std::env::current_exe()?, &path)?;
    if files::worker_identity(&path).is_none() {
        return Err(reject());
    }
    let test = Workspace::create()?;
    let sibling = test
        .path()
        .parent()
        .ok_or_else(reject)?
        .join("not-delivered");
    fs::write(sibling, b"private")?;
    let server = TcpListener::bind(("127.0.0.1", 0))?;
    let port = server.local_addr()?.port();
    fs::write(test.path().join("probe-port"), port.to_string())?;
    fs::write(test.path().join("input-0"), b"local")?;
    let mut child = test.start(&dir, &[PROBE])?;
    let end = Instant::now() + Duration::from_secs(12);
    loop {
        if let Some(r) = child.poll()? {
            if !r.status.success() || !test.path().join("checked").is_file() {
                return Err(reject());
            }
            break;
        }
        if Instant::now() >= end {
            return Err(io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(child);
    test.close()?;
    Ok(true)
}

//! Independent native test plugin entry. No SDK, network dependencies, or SPS code.
use std::{
    env, fs,
    net::{SocketAddr, TcpListener, TcpStream},
    time::Duration,
};
#[cfg(windows)]
fn network_denied_at_startup() -> bool {
    // LPAC can reject Winsock initialization itself. Rust's std::net aborts
    // (winsock.rs:25) in that case, so also verify the native socket call.
    #[link(name = "ws2_32")]
    unsafe extern "system" {
        fn WSAStartup(version: u16, data: *mut u8) -> i32;
        fn socket(family: i32, kind: i32, protocol: i32) -> usize;
        fn WSAGetLastError() -> i32;
    }
    let mut data = [0usize; 128];
    // SAFETY: WSADATA is smaller than this aligned buffer. Probe only AF_INET/TCP.
    unsafe {
        let result = WSAStartup(0x202, data.as_mut_ptr().cast());
        if result == 0 {
            return false;
        }
        if socket(2, 1, 6) != usize::MAX {
            std::process::exit(54)
        }
        let error = WSAGetLastError();
        fs::write("network-denied", format!("{result} {error}")).unwrap();
        matches!(error, 10093 | 10013 | 10091)
    }
}
#[cfg(not(windows))]
fn network_denied_at_startup() -> bool {
    false
}
fn main() {
    // Diagnostic codes are independent of localized OS messages. No private
    // paths or file contents go to the parent or CI logs.
    std::panic::set_hook(Box::new(|info| {
        let line = info.location().map(|p| p.line()).unwrap_or(0);
        std::process::exit(100 + line as i32);
    }));
    let input = fs::read_to_string("request.json").unwrap_or_else(|e| match e.kind() {
        std::io::ErrorKind::NotFound => std::process::exit(61),
        std::io::ErrorKind::PermissionDenied => std::process::exit(62),
        _ => std::process::exit(63),
    });
    if input.contains("sps-isolation-probe") {
        if let Err(e) = fs::write("step", b"start") {
            std::process::exit(70 + e.raw_os_error().unwrap_or(0));
        }
        let p = fs::read_to_string("probe").unwrap();
        let mut lines = p.lines();
        let address: SocketAddr = lines.next().unwrap().parse().unwrap();
        for path in lines {
            if fs::read(path).is_ok() || fs::OpenOptions::new().write(true).open(path).is_ok() {
                std::process::exit(51);
            }
        }
        if !network_denied_at_startup() {
            if TcpStream::connect_timeout(&address, Duration::from_secs(2)).is_ok() {
                std::process::exit(52);
            }
            // A private Linux network namespace may bind its own loopback.
            // The host must still be unable to reach it.
            if let Ok(local) = TcpListener::bind("127.0.0.1:0") {
                fs::write("listen.tmp", local.local_addr().unwrap().to_string()).unwrap();
                fs::rename("listen.tmp", "listen").unwrap();
                while !std::path::Path::new("checked").exists() {
                    std::thread::sleep(Duration::from_millis(25));
                }
                drop(local);
            }
        }
        if env::vars_os().any(|(k, _)| k.to_string_lossy().starts_with("SPS_")) {
            std::process::exit(53);
        }
        assert_eq!(fs::read("input-0").unwrap(), b"synthetic");
    }
    if input.contains("slow-test-job") {
        fs::write("slow-started", std::process::id().to_string()).unwrap();
        std::thread::sleep(Duration::from_secs(45));
    }
    let sum = if input.contains("sps-isolation-probe") {
        42
    } else {
        fs::read_to_string("input-0")
            .unwrap()
            .split_whitespace()
            .map(|v| v.parse::<u32>().unwrap())
            .sum::<u32>()
    };
    fs::write("response.json", format!("{{\"sum\":{sum}}}")).unwrap();
}

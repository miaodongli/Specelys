//! Native capabilities only. Higher layers operate on already checked local resources.
#[cfg(not(any(
    all(target_os = "linux", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
)))]
compile_error!("SPS has no verified process, filesystem and sandbox backend for this target");

mod bridge;
#[cfg_attr(unix, path = "unix/control.rs")]
#[cfg_attr(windows, path = "windows/control.rs")]
mod control;
pub(crate) mod diagnostic;
#[cfg_attr(unix, path = "unix/files.rs")]
#[cfg_attr(windows, path = "windows/files.rs")]
pub(crate) mod files;
#[cfg_attr(unix, path = "unix/scratch.rs")]
#[cfg_attr(windows, path = "windows/scratch.rs")]
pub(crate) mod scratch;
#[cfg(windows)]
mod win;
#[cfg_attr(target_os = "linux", path = "linux/worker.rs")]
#[cfg_attr(target_os = "macos", path = "darwin/worker.rs")]
#[cfg_attr(windows, path = "windows/worker.rs")]
pub(crate) mod worker;
pub(crate) use bridge::{BridgeProcess, recover_sessions};
pub(crate) use control::{ControlListener, launcher_disconnected, shutdown};

#[cfg(target_os = "linux")]
pub(crate) const ID: &str = "linux-x64";
#[cfg(target_os = "macos")]
pub(crate) const ID: &str = "darwin-arm64";
#[cfg(windows)]
pub(crate) const ID: &str = "win32-x64";
#[cfg(test)]
mod probe;

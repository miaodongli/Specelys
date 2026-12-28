//! OS capabilities. Business modules only import this boundary. A new target
//! must supply the complete contract, including isolation, before it can ship.
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub(crate) use linux::*;
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
compile_error!("SPS has no verified process, filesystem and sandbox backend for this target");

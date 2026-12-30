//! The local control pipe has a per-start random name, a private DACL and
//! rejects remote clients. Only a private locator is shared between CLI runs.
use super::{files, win};
use std::{
    io::{self, Write},
    path::PathBuf,
};
use tokio::{
    net::windows::named_pipe::{NamedPipeServer, ServerOptions},
    sync::Mutex,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;

pub(crate) async fn shutdown() -> io::Result<()> {
    tokio::signal::ctrl_c().await
}
pub(crate) async fn launcher_disconnected() -> io::Result<()> {
    if std::env::var("SPS_WATCH_LAUNCHER").as_deref() != Ok("1") {
        return std::future::pending().await;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        use std::io::Read;
        let _ = std::io::stdin().read(&mut [0u8; 1]);
        let _ = tx.send(());
    });
    let _ = rx.await;
    Ok(())
}
fn server(name: &str, first: bool) -> io::Result<NamedPipeServer> {
    let sd = win::descriptor("", "")?;
    let mut sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    // SAFETY: synchronous call, attribute memory and DACL both remain alive.
    unsafe {
        ServerOptions::new()
            .reject_remote_clients(true)
            .first_pipe_instance(first)
            .create_with_security_attributes_raw(name, (&mut sa as *mut SECURITY_ATTRIBUTES).cast())
    }
}
pub struct ControlListener {
    path: PathBuf,
    name: String,
    listener: Mutex<NamedPipeServer>,
}
impl ControlListener {
    pub fn bind(port: u16) -> io::Result<Self> {
        let dir = files::state_dir("control", true)?;
        let path = dir.join(format!("web-{port}"));
        let name = format!(
            r"\\.\pipe\specelys-{:032x}",
            u128::from_le_bytes(files::nonce()?)
        );
        let listener = Mutex::new(server(&name, true)?);
        let mut f = tempfile::NamedTempFile::new_in(dir)?;
        f.write_all(name.as_bytes())?;
        f.persist(&path)?;
        Ok(Self {
            path,
            name,
            listener,
        })
    }
    pub(crate) async fn accept(&self) -> io::Result<Option<NamedPipeServer>> {
        let mut slot = self.listener.lock().await;
        slot.connect().await?;
        Ok(Some(std::mem::replace(
            &mut *slot,
            server(&self.name, false)?,
        )))
    }
}
impl Drop for ControlListener {
    fn drop(&mut self) {
        if files::read_file(&self.path, 128).as_deref() == Some(self.name.as_bytes()) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

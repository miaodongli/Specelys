//! Only locally authenticated peers reach the control command parser.
use std::{
    fs, io,
    os::fd::AsFd,
    os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt},
    path::PathBuf,
};
use tokio::net::{UnixListener, UnixStream};
pub(crate) async fn shutdown() -> io::Result<()> {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    tokio::select! {
        result = tokio::signal::ctrl_c() => result,
        _ = term.recv() => Ok(()),
    }
}

// The CLI owns the only writer of this otherwise unused pipe. No polling of
// PIDs or user terminal input, and no extra thread to keep the runtime alive.
pub(crate) async fn launcher_disconnected() -> io::Result<()> {
    if std::env::var("SPS_WATCH_LAUNCHER").as_deref() != Ok("1") {
        return std::future::pending().await;
    }
    // Node's child_process uses a socket pair for stdio pipes on Linux.
    let fd = io::stdin().as_fd().try_clone_to_owned()?;
    let pipe = std::os::unix::net::UnixStream::from(fd);
    pipe.set_nonblocking(true)?;
    UnixStream::from_std(pipe)?.readable().await
}

pub struct ControlListener {
    listener: UnixListener,
    path: PathBuf,
    ino: u64,
    uid: u32,
}

impl ControlListener {
    // Called only after exclusive TCP bind. A leftover socket for this port
    // can then be reclaimed after a crash, without probing any other service.
    pub fn bind(port: u16) -> io::Result<Self> {
        // SAFETY: geteuid has no preconditions.
        let uid = unsafe { libc::geteuid() };
        let dir = PathBuf::from(format!("/tmp/specelys-{uid}"));
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
        let meta = dir.symlink_metadata()?;
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
            return Err(io::Error::other("SPS 控制目录的所有者或权限不正确。"));
        }
        let path = dir.join(format!("web-{port}.sock"));
        if let Ok(meta) = path.symlink_metadata() {
            if !meta.file_type().is_socket() || meta.uid() != uid {
                return Err(io::Error::other("SPS 控制路径已被占用。"));
            }
            fs::remove_file(&path)?;
        }
        let listener = UnixListener::bind(&path)?;
        let ino = path.symlink_metadata()?.ino();
        Ok(Self {
            listener,
            path,
            ino,
            uid,
        })
    }

    pub(crate) async fn accept(&self) -> io::Result<Option<UnixStream>> {
        let (client, _) = self.listener.accept().await?;
        Ok(client
            .peer_cred()
            .is_ok_and(|peer| peer.uid() == self.uid)
            .then_some(client))
    }
}
impl Drop for ControlListener {
    fn drop(&mut self) {
        if self
            .path
            .symlink_metadata()
            .is_ok_and(|m| m.ino() == self.ino)
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

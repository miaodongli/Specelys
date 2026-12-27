//! Browser leases and a same-user command socket. No HTTP request can stop SPS.
use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::get,
};
use futures_util::{StreamExt, stream};
use serde_json::json;
use std::{
    convert::Infallible,
    fs, io,
    os::fd::AsFd,
    os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    time::{interval, timeout},
};

const GRACE: Duration = Duration::from_secs(10);
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Default)]
struct Activity {
    tabs: usize,
    jobs: usize,
    // --no-open and non-browser clients must be able to wait for the first tab.
    deadline: Option<Instant>,
    stopping: bool,
}

#[derive(Default, Clone)]
pub struct Lifecycle(Arc<Mutex<Activity>>);

struct Lease {
    life: Lifecycle,
    tab: bool,
}

impl Lifecycle {
    fn acquire(&self, tab: bool) -> Result<Lease, StatusCode> {
        let mut state = self.0.lock().unwrap();
        if state.stopping {
            return Err(StatusCode::SERVICE_UNAVAILABLE);
        }
        if tab {
            state.tabs += 1;
            state.deadline = None;
        } else {
            state.jobs += 1;
        }
        Ok(Lease {
            life: self.clone(),
            tab,
        })
    }

    fn should_stop(&self, now: Instant, launcher_gone: bool) -> bool {
        let mut state = self.0.lock().unwrap();
        if state.jobs == 0 && (launcher_gone || state.deadline.is_some_and(|at| at <= now)) {
            state.stopping = true;
        }
        state.stopping
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut state = self.life.0.lock().unwrap();
        if self.tab {
            state.tabs -= 1;
        } else {
            state.jobs -= 1;
        }
        if state.tabs == 0 && (self.tab || state.deadline.is_some()) {
            state.deadline = Some(Instant::now() + GRACE);
        }
    }
}

pub fn routes(life: Lifecycle) -> Router {
    Router::new()
        .route("/api/lifecycle", get(attach))
        .with_state(life)
}

async fn attach(State(life): State<Lifecycle>) -> Result<Body, StatusCode> {
    let tab = life.acquire(true)?;
    let ticks = interval(Duration::from_secs(5));
    Ok(Body::from_stream(stream::unfold(
        (tab, ticks),
        |(tab, mut ticks)| async move {
            ticks.tick().await;
            Some((Ok::<_, Infallible>(".\n"), (tab, ticks)))
        },
    )))
}

// Keep the job lease through streaming responses (including Agent tool calls).
pub async fn track(State(life): State<Lifecycle>, req: Request, next: Next) -> Response {
    if req.method() != Method::POST {
        return next.run(req).await;
    }
    let job = match life.acquire(false) {
        Ok(job) => job,
        Err(status) => return status.into_response(),
    };
    next.run(req).await.map(|body| {
        Body::from_stream(stream::unfold(
            (job, body.into_data_stream()),
            |(job, mut body)| async move { body.next().await.map(|part| (part, (job, body))) },
        ))
    })
}

// The CLI owns the only writer of this otherwise unused pipe. No polling of
// PIDs or user terminal input, and no extra thread to keep the runtime alive.
async fn launcher_disconnected() -> io::Result<()> {
    if std::env::var("SPS_WATCH_LAUNCHER").as_deref() != Ok("1") {
        return std::future::pending().await;
    }
    // Node's child_process uses a socket pair for stdio pipes on Linux.
    let fd = io::stdin().as_fd().try_clone_to_owned()?;
    let pipe = std::os::unix::net::UnixStream::from(fd);
    pipe.set_nonblocking(true)?;
    UnixStream::from_std(pipe)?.readable().await
}

pub struct Control {
    listener: UnixListener,
    path: PathBuf,
    ino: u64,
    uid: u32,
    port: u16,
}

impl Control {
    // Called only after exclusive TCP bind. A leftover socket for this port
    // can then be reclaimed after a crash, without probing any other service.
    pub fn bind(port: u16) -> io::Result<Self> {
        let uid = fs::metadata("/proc/self")?.uid();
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
            port,
        })
    }

    pub async fn run(&self, life: Lifecycle) -> io::Result<()> {
        let mut ticks = interval(Duration::from_millis(250));
        let departure = launcher_disconnected();
        tokio::pin!(departure);
        let mut launcher_gone = false;
        loop {
            tokio::select! {
                _ = &mut departure, if !launcher_gone => launcher_gone = true,
                _ = ticks.tick() => {
                    if life.should_stop(Instant::now(), launcher_gone) {
                        return Ok(());
                    }
                }
                incoming = self.listener.accept() => {
                    let (client, _) = incoming?;
                    if client.peer_cred().is_ok_and(|peer| peer.uid() == self.uid) {
                        // A broken client must never take down the server.
                        let _ = timeout(Duration::from_secs(1), self.command(client, &life)).await;
                    }
                }
            }
        }
    }

    async fn command(&self, mut client: UnixStream, life: &Lifecycle) -> io::Result<()> {
        let mut line = String::new();
        BufReader::new((&mut client).take(256))
            .read_line(&mut line)
            .await?;
        let Some((action, version)) = line.trim_end().split_once(' ') else {
            return Ok(());
        };
        let response = {
            let mut state = life.0.lock().unwrap();
            let result = match action {
                _ if version != VERSION => "mismatch",
                _ if state.stopping => "stopping",
                "status" => "ready",
                "open" => {
                    if state.deadline.is_some() {
                        state.deadline = Some(Instant::now() + Duration::from_secs(30));
                    }
                    "ready"
                }
                "stop" if state.jobs != 0 => "busy",
                "stop" => {
                    state.stopping = true;
                    "stopping"
                }
                _ => return Ok(()),
            };
            json!({
                "app":"specelys", "port": self.port, "version":VERSION,
                "result":result, "tabs":state.tabs, "jobs":state.jobs
            })
        };
        client.write_all(response.to_string().as_bytes()).await
    }
}

impl Drop for Control {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_expiry_before_first_page_or_during_inflight_work() {
        let life = Lifecycle::default();
        let later = || Instant::now() + GRACE * 2;
        drop(life.acquire(false).unwrap());
        assert!(!life.should_stop(later(), false));
        let a = life.acquire(true).unwrap();
        let b = life.acquire(true).unwrap();
        drop(a);
        assert!(!life.should_stop(later(), false));
        drop(b);
        assert!(!life.should_stop(Instant::now(), false));
        let refreshed = life.acquire(true).unwrap();
        assert!(!life.should_stop(later(), false));
        let job = life.acquire(false).unwrap();
        drop(refreshed);
        assert!(!life.should_stop(later(), false));
        drop(job);
        assert!(!life.should_stop(Instant::now(), false));
        assert!(life.should_stop(later(), false));
        assert!(life.acquire(false).is_err());
    }

    #[tokio::test]
    async fn active_response_blocks_stop_until_stream_disconnected() {
        use axum::{middleware, routing::post};
        use tokio::net::{TcpListener, TcpStream};

        let life = Lifecycle::default();
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let control = Control::bind(addr.port()).unwrap();
        let app = Router::new()
            .route(
                "/test",
                post(|| async { Body::from_stream(stream::pending::<Result<&str, Infallible>>()) }),
            )
            .layer(middleware::from_fn_with_state(life.clone(), track));
        let server = tokio::spawn(axum::serve(tcp, app).into_future());
        let mut browser = TcpStream::connect(addr).await.unwrap();
        browser
            .write_all(b"POST /test HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n")
            .await
            .unwrap();
        let mut header = [0; 12];
        timeout(Duration::from_secs(2), browser.read_exact(&mut header))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(&header, b"HTTP/1.1 200");
        let (mut client, peer) = UnixStream::pair().unwrap();
        client
            .write_all(format!("stop {VERSION}\n").as_bytes())
            .await
            .unwrap();
        control.command(peer, &life).await.unwrap();
        let mut data = String::new();
        client.read_to_string(&mut data).await.unwrap();
        let status: serde_json::Value = serde_json::from_str(&data).unwrap();
        assert_eq!(status["jobs"], 1);
        assert_eq!(status["result"], "busy");
        assert!(!life.should_stop(Instant::now(), true));
        drop(browser);
        timeout(Duration::from_secs(2), async {
            while life.0.lock().unwrap().jobs > 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(life.should_stop(Instant::now(), true));
        server.abort();
    }
}

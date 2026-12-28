//! Browser leases and the control protocol. Only authenticated local peers can stop SPS.
use crate::platform::{ControlListener, launcher_disconnected};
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
    io,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    time::{interval, timeout},
};

// Longer than the browser reconnect delay, short enough for an unattended launcher.
const GRACE: Duration = Duration::from_secs(3);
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
    let ticks = interval(Duration::from_secs(1));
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

pub struct Control {
    listener: ControlListener,
    port: u16,
}

impl Control {
    pub fn bind(port: u16) -> io::Result<Self> {
        Ok(Self {
            listener: ControlListener::bind(port)?,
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
                    if let Some(client) = incoming? {
                        // A broken client must never take down the server.
                        let _ = timeout(Duration::from_secs(1), self.command(client, &life)).await;
                    }
                }
            }
        }
    }

    async fn command(
        &self,
        mut client: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
        life: &Lifecycle,
    ) -> io::Result<()> {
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
        let (mut client, peer) = tokio::io::duplex(2048);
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

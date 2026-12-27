//! Local workstation entry point. The browser supplies bytes, never server paths.
mod agent;
mod isolation;
mod jobs;
mod lifecycle;
mod local;
mod plugins;
mod scratch;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::json;
use std::{env, io, path::PathBuf};
use tokio::net::TcpListener;
use tower_http::services::ServeDir;

const GUI_CSP: &str = "sandbox allow-scripts; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const CSP: &str = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

#[tokio::main]
async fn main() -> io::Result<()> {
    let root = PathBuf::from(env::var_os("SPS_WEB_ROOT").unwrap_or_default());
    if !root.is_dir() || !root.join("index.html").is_file() {
        return Err(io::Error::other("找不到 SPS 网页资源，请检查安装包。"));
    }
    let port: u16 = env::var("SPS_PORT")
        .unwrap_or_else(|_| "17836".into())
        .parse()
        .map_err(|_| io::Error::other("SPS_PORT 端口无效。"))?;
    let listener = match TcpListener::bind(("127.0.0.1", port)).await {
        Err(e) if e.kind() == io::ErrorKind::AddrInUse => {
            println!("SPS_BUSY");
            return Ok(());
        }
        result => result?,
    };
    plugins::recover();
    scratch::recover(&env::temp_dir(), scratch::JOB);
    let address = listener.local_addr()?;
    let control = lifecycle::Control::bind(address.port())?;
    let life = lifecycle::Lifecycle::default();
    let app = router(root, address.port(), life.clone());
    println!("SPS_READY http://{address}");

    // Dropping outstanding requests also drops their child process and private temp directory.
    tokio::select! {
        result = axum::serve(listener, app) => result,
        result = control.run(life) => result,
        result = tokio::signal::ctrl_c() => result,
        _ = terminate() => Ok(()),
    }
}

#[cfg(unix)]
async fn terminate() {
    use tokio::signal::unix::{SignalKind, signal};
    signal(SignalKind::terminate())
        .expect("无法监听终止信号")
        .recv()
        .await;
}

#[cfg(not(unix))]
async fn terminate() {
    std::future::pending().await
}

fn router(root: PathBuf, port: u16, life: lifecycle::Lifecycle) -> Router {
    Router::new()
        .route("/api/status", get(plugins::status))
        .route("/api/plugins/{id}/{generation}", get(plugins::describe))
        .route("/extensions/{id}/{generation}", get(plugins::gui))
        .route(
            "/api/plugins/run",
            post(jobs::run).layer(DefaultBodyLimit::max(jobs::LIMIT)),
        )
        .route(
            "/api/plugins/save",
            post(jobs::save).layer(DefaultBodyLimit::max(jobs::LIMIT)),
        )
        .route(
            "/api/plugins/import",
            post(plugins::import).layer(DefaultBodyLimit::max(plugins::MAX_ARCHIVE)),
        )
        .route(
            "/api/plugins",
            get(plugins::status)
                .post(plugins::manage)
                .layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/api/plugins/download",
            post(plugins::download).layer(DefaultBodyLimit::max(4096)),
        )
        .merge(agent::routes())
        .merge(local::routes())
        .merge(lifecycle::routes(life.clone()))
        .fallback_service(ServeDir::new(root))
        .layer(middleware::from_fn_with_state(life, lifecycle::track))
        .layer(middleware::from_fn_with_state(port, local_only))
}

fn allowed(port: u16, request: &Request) -> bool {
    let headers = request.headers();
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
        return false;
    }
    if request.uri().path().starts_with("/api/")
        && !headers
            .get("x-sps")
            .is_some_and(|value| value == "workbench")
    {
        return false;
    }
    // Same-origin fetch GET may omit Origin. A cross-origin form POST must never start a job.
    match headers.get(header::ORIGIN) {
        Some(origin) => origin == format!("http://{host}").as_str(),
        None => request.method() != Method::POST,
    }
}

async fn local_only(State(port): State<u16>, req: Request, next: Next) -> Response {
    let frame =
        req.uri().path().starts_with("/extensions/") || req.uri().path() == "/project-preview";
    let mut res = if allowed(port, &req)
        && (!frame
            || req
                .headers()
                .get("sec-fetch-dest")
                .is_some_and(|d| d == "iframe"))
    {
        next.run(req).await
    } else {
        ApiError(StatusCode::FORBIDDEN, "只允许当前本机工作台发起请求。").into_response()
    };
    let headers = res.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(if frame { GUI_CSP } else { CSP }),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    res
}

#[derive(Debug)]
struct ApiError(StatusCode, &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;

    #[test]
    fn only_same_origin_posts_with_workbench_header_can_launch() {
        let mut req = Request::post("/api/plugins/run")
            .header("Host", "127.0.0.1:2222")
            .header("Origin", "http://127.0.0.1:2222")
            .header("X-SPS", "workbench")
            .body(Body::empty())
            .unwrap();
        assert!(allowed(2222, &req));
        assert!(!allowed(1111, &req));
        req.headers_mut().remove("X-SPS");
        assert!(!allowed(2222, &req));
        req.headers_mut()
            .insert("X-SPS", HeaderValue::from_static("workbench"));
        req.headers_mut().remove("Origin");
        assert!(!allowed(2222, &req));
        req.headers_mut()
            .insert("Origin", HeaderValue::from_static("http://localhost:2222"));
        assert!(!allowed(2222, &req));
        req.headers_mut()
            .insert("Host", HeaderValue::from_static("localhost:2222"));
        assert!(allowed(2222, &req));
    }
}

//! Short-lived local operations. Each child gets one request on stdin, never in argv.
//! Neither file browsing nor history lookup needs a running model or a login.
use crate::agent::{Bridge, Pool, retire_chats, retire_provider};
use axum::extract::State;
use axum::{Json, Router, extract::DefaultBodyLimit, http::StatusCode, routing::post};
use axum::{
    body::Body,
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    sync::{Mutex, Semaphore},
    time::timeout,
};

static READERS: Semaphore = Semaphore::const_new(6);
static CONNECTIONS: Mutex<()> = Mutex::const_new(());
type Reply = Result<Json<Value>, StatusCode>;

pub fn routes() -> Router<Pool> {
    Router::new()
        .route(
            "/api/project-file",
            post(project_file).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route("/project-preview", get(preview_shell))
        .route(
            "/api/library",
            post(library).layer(DefaultBodyLimit::max(8 * 1024 * 1024)),
        )
        .route(
            "/api/agent/connections",
            post(connections).layer(DefaultBodyLimit::max(16 * 1024)),
        )
}
// An opaque, sandboxed iframe receives only the document the user opened.
// No project identifier or file name is ever placed in a URL.
async fn preview_shell() -> axum::response::Html<&'static str> {
    axum::response::Html(include_str!("project-preview.html"))
}

static FILES: Semaphore = Semaphore::const_new(2);
async fn project_file(Json(req): Json<Value>) -> Result<Response, StatusCode> {
    let permit = FILES
        .acquire()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let mut bridge = Bridge::launch().map_err(|_| StatusCode::BAD_GATEWAY)?;
    let header = timeout(Duration::from_secs(45), async {
        bridge
            .send(json!({"kind":"project-file","data":req}))
            .await?;
        bridge.read().await
    })
    .await
    .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if header["kind"] != "project-file" {
        return Err(StatusCode::BAD_GATEWAY);
    }
    if let Some(message) = header["error"].as_str() {
        bridge.retire();
        return Ok((StatusCode::BAD_REQUEST, Json(json!({"error":message}))).into_response());
    }
    let size = header["size"]
        .as_u64()
        .filter(|n| *n <= crate::jobs::LIMIT as u64)
        .ok_or(StatusCode::BAD_GATEWAY)? as usize;
    let chunks = futures_util::stream::try_unfold(
        (bridge, size, permit),
        |(mut bridge, left, permit)| async move {
            if left == 0 {
                bridge.retire();
                return Ok::<_, std::io::Error>(None);
            }
            let n = left.min(96 * 1024);
            let bytes = timeout(Duration::from_secs(20), bridge.read_bytes(n)).await??;
            Ok(Some((bytes, (bridge, left - n, permit))))
        },
    );
    Response::builder()
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_DISPOSITION, "attachment")
        .body(Body::from_stream(chunks))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

async fn library(State(pool): State<Pool>, Json(req): Json<Value>) -> Reply {
    let _permit = READERS
        .acquire()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let answer = invoke("library", req).await?;
    retire_chats(&pool, &answer.0["retire"], None);
    Ok(answer)
}
async fn connections(State(pool): State<Pool>, Json(req): Json<Value>) -> Reply {
    // Read atomic catalog snapshots immediately, even during a slow provider refresh.
    if req["action"] == "list" {
        let _permit = READERS
            .acquire()
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        return invoke("connections", req).await;
    }
    let _guard = CONNECTIONS.lock().await;
    let change = matches!(req["action"].as_str(), Some("save" | "remove"));
    let provider = req["provider"].as_str().unwrap_or_default().to_owned();
    let answer = invoke("connections", req).await?;
    if change && answer.0.get("error").is_none() {
        retire_provider(&pool, &provider);
    }
    Ok(answer)
}
pub(crate) async fn invoke(kind: &str, req: Value) -> Reply {
    let mut process = Bridge::launch().map_err(|_| StatusCode::BAD_GATEWAY)?;
    let result = timeout(Duration::from_secs(55), async {
        process.send(json!({"kind":kind,"data":req})).await?;
        process.read().await
    })
    .await;
    process.retire();
    let value = result
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if value["kind"] != kind {
        return Err(StatusCode::BAD_GATEWAY);
    }
    Ok(Json(value["data"].clone()))
}

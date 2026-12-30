//! Local transport only. The packaged runtime owns the model and tool loop.
//! Each browser conversation leases its bridge for one turn at a time.
use crate::{jobs, platform::BridgeProcess};
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use futures_util::stream;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    env, io,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout},
    sync::{mpsc, oneshot},
    time::{sleep, timeout},
};

const IDLE: Duration = Duration::from_secs(600);
const ACCOUNT: &str = "@account";
const ONCE: &str = "@once";
const MAX_SESSIONS: usize = 8;

pub(crate) struct Bridge {
    process: BridgeProcess,
    // A late acknowledgement must not match a steer in the next turn.
    steer_seq: u64,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
}

fn test_endpoint(url: &str) -> bool {
    // A malformed override must not silently fall through to a paid endpoint.
    let Some(url) = url.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    let port = url.strip_suffix("/v1").unwrap_or(url);
    port.chars().all(|c| c.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|port| port != 0)
}

impl Bridge {
    pub(crate) fn launch() -> io::Result<Self> {
        Self::start(false)
    }

    fn start(temporary: bool) -> io::Result<Self> {
        let test = env::var_os("SPS_TEST_RESPONSES_URL");
        if let Some(url) = &test
            && !url.to_str().is_some_and(test_endpoint)
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self::connect(BridgeProcess::start(
            temporary,
            test.as_deref(),
        )?))
    }

    fn connect(mut process: BridgeProcess) -> Self {
        let (input, output) = process.pipes();
        Self {
            process,
            input,
            output: BufReader::new(output).lines(),
            steer_seq: 0,
        }
    }

    pub(crate) async fn send(&mut self, msg: Value) -> io::Result<()> {
        self.input.write_all(format!("{msg}\n").as_bytes()).await
    }

    pub(crate) async fn read(&mut self) -> io::Result<Value> {
        let line = self
            .output
            .next_line()
            .await?
            .ok_or(io::ErrorKind::UnexpectedEof)?;
        Ok(serde_json::from_str(&line)?)
    }

    // Only used by the one-shot local file endpoint after its JSON header.
    pub(crate) async fn read_bytes(&mut self, size: usize) -> io::Result<Vec<u8>> {
        let mut bytes = vec![0u8; size];
        self.output.get_mut().read_exact(&mut bytes).await?;
        Ok(bytes)
    }

    pub(crate) fn retire(self) {
        // Closing stdin lets the bridge release its own resources before the
        // kill_on_drop fallback. Runtime shutdown drops the child directly.
        drop(self.input);
        self.process.retire();
    }
}

enum Control {
    Report(Receipt),
    Steer(Steer, oneshot::Sender<bool>),
}

#[derive(Clone, Copy)]
enum Retired {
    Research,
    Provider,
}

enum Slot {
    Idle(Box<Bridge>, Instant),
    Busy {
        rejoin: Option<Rejoin>,
        control: mpsc::Sender<Control>,
        calls: HashMap<String, Arc<Value>>,
        // Dropping the sender cancels silently for an explicit close.
        stop: oneshot::Sender<Retired>,
    },
}

pub(crate) struct Session {
    chatgpt: bool,
    conversation: String,
    provider: String,
    slot: Slot,
}

pub(crate) type Pool = Arc<Mutex<HashMap<String, Session>>>;

struct Lease {
    pool: Pool,
    id: String,
    control: mpsc::Sender<Control>,
    incoming: mpsc::Receiver<Control>,
    stopped: Option<oneshot::Receiver<Retired>>,
    bridge: Option<Box<Bridge>>,
    preparing: bool,
}

fn valid_session(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

impl Lease {
    fn acquire(pool: &Pool, id: &str, chatgpt: bool) -> Result<Self, StatusCode> {
        let mut sessions = pool.lock().unwrap();
        if let Some(entry) = sessions.get(id) {
            if matches!(entry.slot, Slot::Busy { .. }) || entry.chatgpt != chatgpt {
                return Err(StatusCode::CONFLICT);
            }
        } else if id != ACCOUNT
            && sessions.len() - usize::from(sessions.contains_key(ACCOUNT)) >= MAX_SESSIONS
        {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let (stop, stopped) = oneshot::channel();
        let (control, incoming) = mpsc::channel(16);
        let slot = Slot::Busy {
            rejoin: None,
            control: control.clone(),
            calls: HashMap::new(),
            stop,
        };
        let old = sessions.insert(
            id.to_string(),
            Session {
                chatgpt,
                conversation: String::new(),
                provider: String::new(),
                slot,
            },
        );
        let bridge = match old {
            Some(Session {
                slot: Slot::Idle(mut proc, _),
                ..
            }) => proc.process.running().then_some(proc),
            _ => None,
        };
        Ok(Self {
            pool: pool.clone(),
            id: id.to_owned(),
            control,
            incoming,
            stopped: Some(stopped),
            bridge,
            preparing: false,
        })
    }

    fn bind(&self, payload: &Value) -> Result<(), StatusCode> {
        let mut sessions = self.pool.lock().unwrap();
        if let Some(chat) = payload["conversationId"]
            .as_str()
            .filter(|c| valid_session(c))
            && sessions.iter().any(|(id, s)| {
                id != &self.id && s.conversation == chat && matches!(s.slot, Slot::Busy { .. })
            })
        {
            return Err(StatusCode::CONFLICT);
        }
        let entry = sessions.get_mut(&self.id).ok_or(StatusCode::CONFLICT)?;
        if !matches!(&entry.slot,Slot::Busy {control,..} if control.same_channel(&self.control)) {
            return Err(StatusCode::CONFLICT);
        }
        entry.conversation = payload["conversationId"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        entry.provider = payload["provider"].as_str().unwrap_or_default().to_owned();
        Ok(())
    }

    fn process(&mut self, temporary: bool) -> io::Result<&mut Bridge> {
        if self.bridge.is_none() {
            self.bridge = Some(Box::new(Bridge::start(temporary)?));
        }
        Ok(self.bridge.as_deref_mut().unwrap())
    }

    fn register_call(&self, event: &Value, project: Option<&str>) -> io::Result<()> {
        let id = event["id"].as_str().ok_or(io::ErrorKind::InvalidData)?;
        let mut sessions = self.pool.lock().unwrap();
        if id.is_empty()
            || sessions
                .values()
                .any(|entry| matches!(&entry.slot, Slot::Busy {calls,..} if calls.contains_key(id)))
        {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if let Some(Session {
            slot: Slot::Busy { control, calls, .. },
            conversation,
            ..
        }) = sessions.get_mut(&self.id)
            && control.same_channel(&self.control)
        {
            // Keep only an operation capability, never the payload or any
            // renderer-provided declaration. Dropping this slot retires it.
            let permit = if event["tool"] == "plugin_call" && event["binding"].is_object() {
                json!({"project":project,"plugin":event["args"]["plugin"],"operation":event["args"]["operation"],
                    "output":event["args"]["output"],"binding":event["binding"],"chat":conversation})
            } else {
                Value::Null
            };
            calls.insert(id.to_owned(), Arc::new(permit));
            return Ok(());
        }
        Err(io::ErrorKind::Interrupted.into())
    }

    fn finish(&mut self, reuse: bool) {
        let mut sessions = self.pool.lock().unwrap();
        // Close can race an immediate new turn with the same session id.
        // Never restore the old process or remove the new owner's slot.
        if let Some(entry) = sessions.get_mut(&self.id)
            && let Slot::Busy { control, .. } = &entry.slot
            && control.same_channel(&self.control)
        {
            if reuse
                && self.id != ONCE
                && let Some(bridge) = self.bridge.take()
            {
                entry.slot = Slot::Idle(bridge, Instant::now());
            } else {
                sessions.remove(&self.id);
            }
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.finish(false);
        if let Some(mut bridge) = self.bridge.take() {
            // During synchronous projection the JS event loop can't service EOF.
            // Stop before it can start a provider request on a canceled turn.
            if self.preparing {
                bridge.process.cancel_preparation();
            }
            bridge.retire();
        }
    }
}

fn discard(pool: &Pool, reason: Option<Retired>, discard_if: impl Fn(&str, &Session) -> bool) {
    for (_, session) in pool
        .lock()
        .unwrap()
        .extract_if(|id, entry| discard_if(id, entry))
    {
        match session.slot {
            Slot::Idle(process, _) => process.retire(),
            Slot::Busy { stop, .. } => {
                if let Some(reason) = reason {
                    let _ = stop.send(reason);
                }
            }
        }
    }
}

// Invalidate both idle Core processes and currently leased turns, including
// other tabs. Session IDs come from the browser; authority is per conversation.
pub(crate) fn retire_chats(pool: &Pool, ids: &Value, except: Option<&str>) {
    let Some(array) = ids.as_array() else { return };
    let chats: HashSet<_> = array
        .iter()
        .filter_map(Value::as_str)
        .filter(|s| valid_session(s))
        .collect();
    if !chats.is_empty() {
        discard(pool, Some(Retired::Research), |id, entry| {
            Some(id) != except && chats.contains(entry.conversation.as_str())
        });
    }
}
pub(crate) fn retire_provider(pool: &Pool, provider: &str) {
    if !provider.is_empty() {
        discard(pool, Some(Retired::Provider), |_, entry| {
            entry.provider == provider
        });
    }
}
pub fn routes() -> Router {
    let pool = Pool::default();
    let weak = Arc::downgrade(&pool);
    tokio::spawn(async move {
        while weak.strong_count() != 0 {
            sleep(Duration::from_secs(15)).await;
            if let Some(pool) = weak.upgrade() {
                discard(
                    &pool,
                    None,
                    |_, session| matches!(&session.slot, Slot::Idle(_, at) if at.elapsed() >= IDLE),
                );
            }
        }
    });
    Router::new()
        .route("/api/agent", post(turn))
        .route("/api/agent/resume", post(resume))
        .route("/api/agent/report", post(report))
        .route("/api/agent/steer", post(steer))
        .route("/api/agent/close", post(close))
        .route("/api/agent/account", post(account))
        .layer(DefaultBodyLimit::max(48 * 1024))
        .route(
            "/api/plugins/run",
            post(jobs::run).layer(DefaultBodyLimit::max(jobs::LIMIT)),
        )
        .route(
            "/api/plugins/save",
            post(jobs::save).layer(DefaultBodyLimit::max(jobs::LIMIT)),
        )
        .merge(crate::local::routes())
        .with_state(pool)
}

pub(crate) fn operation(pool: &Pool, id: &str) -> Option<std::sync::Weak<Value>> {
    pool.lock().ok()?.values().find_map(|entry| {
        if let Slot::Busy { calls, .. } = &entry.slot {
            return calls.get(id).filter(|p| p.is_object()).map(Arc::downgrade);
        }
        None
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    id: String,
    result: Value,
}

async fn report(State(pool): State<Pool>, Json(reply): Json<Receipt>) -> StatusCode {
    for entry in pool.lock().unwrap().values_mut() {
        if let Slot::Busy { control, calls, .. } = &mut entry.slot
            && calls.contains_key(&reply.id)
        {
            let id = reply.id.clone();
            if control.try_send(Control::Report(reply)).is_ok() {
                calls.remove(&id);
                return StatusCode::NO_CONTENT;
            }
            break;
        }
    }
    StatusCode::CONFLICT
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Steer {
    #[serde(default)]
    notice: bool,
    board: Option<Value>,
    session: String,
    text: String,
}

async fn steer(State(pool): State<Pool>, Json(request): Json<Steer>) -> StatusCode {
    if !valid_session(&request.session) || request.text.trim().is_empty() {
        return StatusCode::BAD_REQUEST;
    }
    let (send, reply) = oneshot::channel();
    {
        let sessions = pool.lock().unwrap();
        let Some(Session {
            slot: Slot::Busy { control, .. },
            ..
        }) = sessions.get(&request.session)
        else {
            return StatusCode::CONFLICT;
        };
        if control.try_send(Control::Steer(request, send)).is_err() {
            return StatusCode::CONFLICT;
        }
    }
    if matches!(timeout(Duration::from_secs(15), reply).await, Ok(Ok(true))) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::CONFLICT
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Close {
    session: String,
}

async fn close(State(pool): State<Pool>, Json(request): Json<Close>) -> StatusCode {
    if !valid_session(&request.session) {
        return StatusCode::BAD_REQUEST;
    }
    discard(&pool, None, |id, _| id == request.session);
    StatusCode::NO_CONTENT
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Account {
    action: String,
}

async fn account(
    State(pool): State<Pool>,
    Json(request): Json<Account>,
) -> Result<Json<Value>, StatusCode> {
    let action = request.action.as_str();
    if !matches!(action, "status" | "login" | "logout" | "cancel") {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut lease = Lease::acquire(&pool, ACCOUNT, false)?;
    let process = lease.process(false).map_err(|_| StatusCode::BAD_GATEWAY)?;
    let response = timeout(Duration::from_secs(30), async {
        process
            .send(json!({"kind":"account","action":action}))
            .await?;
        process.read().await
    })
    .await
    .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    .map_err(|_| StatusCode::BAD_GATEWAY)?;
    if response["kind"] != "account" || !response["loggedIn"].is_boolean() {
        return Err(StatusCode::BAD_GATEWAY);
    }
    if matches!(action, "login" | "logout") && response["error"].is_null() {
        discard(&pool, Some(Retired::Provider), |_, session| session.chatgpt);
    }
    lease.finish(true);
    let mut public = json!({"kind":"account", "loggedIn":response["loggedIn"]});
    for name in ["authUrl", "userCode", "error"] {
        if let Some(s) = response[name].as_str() {
            public[name] = Value::String(s.to_owned());
        }
    }
    if let Some(pending) = response["pending"].as_bool() {
        public["pending"] = Value::Bool(pending);
    }
    Ok(Json(public))
}

// A single tab may briefly rejoin an in-flight text stream. No operation,
// permission card, artifact, or previous event buffer is replayed.
struct Rejoin {
    attempt: String,
    client: mpsc::WeakSender<String>,
    attach: oneshot::Sender<mpsc::Sender<String>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resume {
    session: String,
    conversation_id: String,
    attempt: String,
}
async fn resume(State(pool): State<Pool>, Json(req): Json<Resume>) -> Result<Response, StatusCode> {
    let mut sessions = pool.lock().unwrap();
    let entry = sessions
        .get_mut(&req.session)
        .filter(|s| s.conversation == req.conversation_id)
        .ok_or(StatusCode::GONE)?;
    let Slot::Busy { rejoin, calls, .. } = &mut entry.slot else {
        return Err(StatusCode::GONE);
    };
    let link = rejoin
        .as_ref()
        .filter(|r| r.attempt == req.attempt)
        .ok_or(StatusCode::GONE)?;
    if !calls.is_empty() || link.client.upgrade().is_some_and(|s| !s.is_closed()) {
        return Err(StatusCode::CONFLICT);
    }
    let (tx, rx) = mpsc::channel(16);
    rejoin
        .take()
        .ok_or(StatusCode::GONE)?
        .attach
        .send(tx)
        .map_err(|_| StatusCode::GONE)?;
    Ok(response_stream(rx))
}
fn response_stream(rx: mpsc::Receiver<String>) -> Response {
    let body = Body::from_stream(stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|s| (Ok::<_, Infallible>(s), rx))
    }));
    (
        [(header::CONTENT_TYPE, "application/x-ndjson; charset=utf-8")],
        body,
    )
        .into_response()
}

async fn relay(
    mut events: mpsc::Receiver<String>,
    mut client: mpsc::Sender<String>,
    attach: oneshot::Receiver<mpsc::Sender<String>>,
) {
    let mut attach = Some(attach);
    let mut started = false;
    let mut interactive = false;
    loop {
        tokio::select! {
            biased;
            _=client.closed()=>{
                // Never wait out a lost approval, a file transfer, or a workspace preparation.
                if !started||interactive {return}
                let Some(link)=attach.take() else{return};
                let Ok(Ok(next))=timeout(Duration::from_secs(8),link).await else{return};
                client=next;
            },
            item=events.recv()=>{
                let Some(line)=item else{return};
                let Ok(message)=serde_json::from_str::<Value>(&line) else{return};
                match message["kind"].as_str(){
                    Some("context")=>started=true,
                    Some("answer"|"error"|"delta"|"progress"|"summary"|"summaryDelta"|"commentary"|"workspace")=>{},
                    _=>interactive=true,
                }
                if interactive&&attach.is_none(){
                    let _=client.send(format!("{}\n",json!({"kind":"error","text":"工作台已重新加载，操作已中断。请先核对现场。"}))).await;
                    return
                }
                if client.send(line).await.is_err() && interactive {return}
            }
        }
    }
}

async fn turn(
    State(pool): State<Pool>,
    Json(mut payload): Json<Value>,
) -> Result<Response, StatusCode> {
    let Some(fields) = payload.as_object_mut() else {
        return Err(StatusCode::BAD_REQUEST);
    };
    fields.insert("kind".into(), json!("turn"));
    let id = match payload.get("session") {
        None => ONCE,
        Some(Value::String(id)) if valid_session(id) => id,
        _ => return Err(StatusCode::BAD_REQUEST),
    };
    let lease = Lease::acquire(&pool, id, payload["provider"] == "codex")?;
    lease.bind(&payload)?;
    let (tx, rx) = mpsc::channel::<String>(16);
    let tx = if let Some(attempt) = payload["attempt"].as_str().filter(|id| valid_session(id)) {
        let (attach, incoming) = oneshot::channel();
        let mut pool = pool.lock().unwrap();
        let session = pool.get_mut(id).ok_or(StatusCode::CONFLICT)?;
        let Slot::Busy {
            rejoin, control, ..
        } = &mut session.slot
        else {
            return Err(StatusCode::CONFLICT);
        };
        if !control.same_channel(&lease.control) {
            return Err(StatusCode::CONFLICT);
        }
        *rejoin = Some(Rejoin {
            attempt: attempt.to_owned(),
            client: tx.downgrade(),
            attach,
        });
        let (out, events) = mpsc::channel(4);
        tokio::spawn(relay(events, tx, incoming));
        out
    } else {
        tx
    };
    tokio::spawn(stream_turn(lease, tx, payload));
    Ok(response_stream(rx))
}

async fn stream_turn(mut lease: Lease, tx: mpsc::Sender<String>, payload: Value) {
    let stopped = lease.stopped.take().unwrap();
    let result = tokio::select! {
        biased;
        _ = tx.closed() => return,
        reason = stopped => {
            let text = match reason {
                Ok(Retired::Research) => "研究记录或授权已更新，本轮已停止。",
                Ok(Retired::Provider) => "模型连接或账号已更换，本轮已停止。",
                Err(_) => return,
            };
            Ok(Ok(json!({"kind":"error","text":text})))
        },
        result = timeout(Duration::from_secs(3600), run(&mut lease, &tx, payload)) => result,
    };
    let last = match result {
        Ok(Ok(event)) => {
            lease.finish(event["kind"] == "answer");
            event
        }
        Ok(Err(_)) | Err(_) if lease.preparing => {
            json!({"kind":"error","text":"项目文件准备失败。请检查项目目录和可用空间。"})
        }
        Ok(Err(_)) => {
            json!({"kind":"error","text":"本机 Agent 进程已断开，请重新发送。"})
        }
        Err(_) => json!({"kind":"error","text":"助手等待超时，工作台仍可手动操作。"}),
    };
    drop(lease);
    let _ = tx.send(format!("{last}\n")).await;
}

async fn run(lease: &mut Lease, tx: &mpsc::Sender<String>, payload: Value) -> io::Result<Value> {
    // Always own the projected working directory outside the selected project.
    // Rust reclaims it with the bridge even on cancellation or abnormal shutdown.
    // A standalone scope never becomes a project and cannot resolve a root.
    let project = payload["projectId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map(str::to_owned);
    lease.process(true)?.send(payload).await?;
    let mut acks: HashMap<String, oneshot::Sender<bool>> = HashMap::new();
    // Time this outside the busy bridge. Short projections never flash a label.
    let delay = sleep(Duration::ZERO);
    tokio::pin!(delay);
    let mut shown = false;
    loop {
        let proc = lease.bridge.as_deref_mut().unwrap();
        tokio::select! {
            _ = &mut delay, if lease.preparing && !shown => {
                shown = true;
                tx.send("{\"kind\":\"workspace\",\"active\":true}\n".into()).await
                    .map_err(|_| io::ErrorKind::BrokenPipe)?;
            }
            Some(msg) = lease.incoming.recv() => match msg {
                Control::Report(Receipt {id, result}) => {
                    proc.send(json!({"kind":"report", "id":id, "result":result})).await?;
                }
                Control::Steer(request,reply) => {
                    if !reply.is_closed() {
                        acks.retain(|_, pending| !pending.is_closed());
                        if acks.len() >= 16 {
                            let _ = reply.send(false);
                            continue;
                        }
                        proc.steer_seq += 1;
                        let id = format!("steer-{}", proc.steer_seq);
                        proc.send(json!({"kind":"steer","id":id,"text":request.text,"notice":request.notice,"board":request.board})).await?;
                        acks.insert(id,reply);
                    }
                }
            },
            next = proc.read() => {
                let event = next?;
                match event["kind"].as_str() {
                    Some("host") => {
                        let request=&event["request"];
                        let response=if request["action"]=="workspace_command" {
                            match proc.process.command(request["cmd"].as_str().unwrap_or("")).await {
                                Ok((status,output))=>json!({"ok":true,"data":{"status":status,"output":output}}),
                                Err(_)=>json!({"ok":false,"code":"command_unavailable"}),
                            }
                        } else { crate::plugins::host(&proc.process,request.clone(),project.clone()).await };
                        proc.send(json!({"kind":"host","id":event["id"],"result":response})).await?;
                        continue;
                    }
                    Some("permission"|"reserve")=>{
                        lease.register_call(&event,project.as_deref())?;
                    }
                    Some("registry"|"released"|"context")=>{}
                    Some("workspace") => {
                        lease.preparing = event["active"].as_bool().ok_or(io::ErrorKind::InvalidData)?;
                        if lease.preparing {
                            delay.as_mut().reset(tokio::time::Instant::now() + Duration::from_millis(450));
                        } else if shown {
                            tx.send("{\"kind\":\"workspace\",\"active\":false}\n".into()).await
                                .map_err(|_| io::ErrorKind::BrokenPipe)?;
                            shown = false;
                        }
                        continue;
                    }
                    Some("retire") => {
                        retire_chats(&lease.pool, &event["chats"],Some(&lease.id));
                        continue;
                    }
                    Some("steered") => {
                        if let Some(id) = event["id"].as_str()
                            && let Some(reply) = acks.remove(id) {
                            let _ = reply.send(event["ok"]==true);
                        }
                        continue;
                    }
                    Some("answer"|"error") => return Ok(event),
                    Some("call") => lease.register_call(&event,project.as_deref())?,
                    // File chunks are one way, from this bridge to its local page.
                    // They are never tool results or messages back to the model.
                    Some("artifact") if event["data"].as_str().is_some_and(|data| data.len() <= 128 * 1024) => {}
                    Some("delta"|"progress"|"research"|"shell"|"summary"|"summaryDelta"|"commentary") => {}
                    _ => return Err(io::ErrorKind::InvalidData.into()),
                }
                tx.send(format!("{event}\n")).await.map_err(|_| io::ErrorKind::BrokenPipe)?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "b0025429-8dd6-4ccc-ba85-b2cb79051a71";
    const B: &str = "b0025429-8dd6-4ccc-ba85-b2cb79051a72";

    #[tokio::test]
    async fn one_active_lease_per_conversation_even_when_tabs_disagree() {
        let pool: Pool = Default::default();
        let owner = Lease::acquire(&pool, A, false).unwrap();
        owner.bind(&json!({"conversationId":A})).unwrap();
        let other = Lease::acquire(&pool, B, false).unwrap();
        assert_eq!(
            other.bind(&json!({"conversationId":A})),
            Err(StatusCode::CONFLICT)
        );
        other.bind(&json!({"conversationId":B})).unwrap();
        drop(owner);
        other.bind(&json!({"conversationId":A})).unwrap();
    }

    #[tokio::test]
    async fn text_stream_accepts_one_rejoin_but_never_routes_a_new_operation() {
        let (events, source) = mpsc::channel(4);
        let (out, mut page) = mpsc::channel(4);
        let (attach, incoming) = oneshot::channel();
        let worker = tokio::spawn(relay(source, out, incoming));
        events
            .send(json!({"kind":"context"}).to_string())
            .await
            .unwrap();
        assert_eq!(event(&mut page).await["kind"], "context");
        drop(page);
        let (replacement, mut joined) = mpsc::channel(4);
        attach.send(replacement).unwrap();
        events
            .send(json!({"kind":"delta","text":"same answer"}).to_string())
            .await
            .unwrap();
        assert_eq!(event(&mut joined).await["text"], "same answer");
        events
            .send(json!({"kind":"call","id":A,"tool":"plugin_call"}).to_string())
            .await
            .unwrap();
        let denied = event(&mut joined).await;
        assert_eq!(denied["kind"], "error");
        assert!(!denied.to_string().contains(A));
        worker.await.unwrap();
        assert!(events.is_closed());
    }

    #[tokio::test]
    async fn detached_approval_or_preparation_terminates_without_grace_period() {
        for kind in ["approval", "workspace", "call", "artifact"] {
            let (events, source) = mpsc::channel(4);
            let (out, mut page) = mpsc::channel(4);
            let (attach, incoming) = oneshot::channel();
            let worker = tokio::spawn(relay(source, out, incoming));
            if kind != "workspace" {
                events
                    .send(json!({"kind":"context"}).to_string())
                    .await
                    .unwrap();
                event(&mut page).await;
            }
            events.send(json!({"kind":kind}).to_string()).await.unwrap();
            assert_eq!(event(&mut page).await["kind"], kind);
            drop(page);
            timeout(Duration::from_secs(1), worker)
                .await
                .unwrap()
                .unwrap();
            assert!(events.is_closed());
            assert!(attach.is_closed());
        }
    }

    // This child never launches an agent or accesses the network or real credentials.
    // The turn counter and steering text exercise the bridge lifetime and routing.
    fn fixture(pool: &Pool, id: &str, chatgpt: bool) {
        let mut cmd = tokio::process::Command::new("node");
        cmd.env_clear();
        for key in ["PATH", "SystemRoot", "WINDIR", "TMP", "TEMP"] {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        cmd.args([
            "-e",
            r#"
const send = value => console.log(JSON.stringify(value))
let turn = 0, label, text
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const event = JSON.parse(line)
  switch(event.kind) {
    case 'account':return send({kind:'account', loggedIn:false,secret:'not public'})
    case 'turn':
      if ('prepare' in event) {
        send({kind:'workspace',active:true})
        if(event.prepare==='broken')process.exit(1)
        return setTimeout(()=>{
          send({kind:'workspace',active:false})
          send({kind:'answer',text:'done'})
        },event.prepare==='slow'?750:0)
      }
      turn++
      label=event.session
      text=''
      send({kind:'progress',text:'running'})
      return send({kind:'call',tool:'plugin_discover',args:{},id:label})
    case 'steer':
      text=event.text
      return send({kind:'steered',id:event.id,ok:true})
    case 'report':
      require('node:assert/strict').equal(event.id,label)
      send({kind:'delta',text})
      return send({kind:'answer',text:text+turn})
  }
})
"#,
        ]);
        let mut lease = Lease::acquire(pool, id, chatgpt).unwrap();
        lease.bridge = Some(Box::new(Bridge::connect(
            BridgeProcess::spawn(cmd).unwrap(),
        )));
        lease.finish(true);
    }

    async fn begin(pool: &Pool, id: &str) -> mpsc::Receiver<String> {
        let lease = Lease::acquire(pool, id, false).unwrap();
        assert!(lease.bridge.is_some(), "fixture missing");
        let (tx, mut stream) = mpsc::channel(8);
        tokio::spawn(stream_turn(lease, tx, json!({"kind":"turn", "session":id})));
        assert_eq!(event(&mut stream).await["kind"], "progress");
        assert_eq!(event(&mut stream).await["id"], id);
        stream
    }

    async fn event(stream: &mut mpsc::Receiver<String>) -> Value {
        serde_json::from_str(
            &timeout(Duration::from_secs(4), stream.recv())
                .await
                .unwrap()
                .unwrap(),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn only_slow_preparation_shows_progress_and_a_broken_bridge_is_not_a_provider_error() {
        let pool = Pool::default();
        fixture(&pool, A, false);
        for stage in ["fast", "slow", "broken"] {
            let lease = Lease::acquire(&pool, A, false).unwrap();
            let (tx, mut rx) = mpsc::channel(8);
            tokio::spawn(stream_turn(
                lease,
                tx,
                json!({"kind":"turn", "session": A, "prepare":stage}),
            ));
            if stage == "slow" {
                for active in [true, false] {
                    assert_eq!(
                        event(&mut rx).await,
                        json!({"kind":"workspace","active":active})
                    );
                }
            }
            let end = event(&mut rx).await;
            if stage == "broken" {
                assert_eq!(end["kind"], "error");
                assert!(end["text"].as_str().unwrap().contains("项目文件准备失败"));
            } else {
                assert_eq!(end["kind"], "answer");
            }
        }
    }

    async fn receipt(pool: &Pool, id: &str) -> StatusCode {
        report(
            State(pool.clone()),
            Json(Receipt {
                id: id.into(),
                result: json!({"ok":true}),
            }),
        )
        .await
    }

    #[test]
    fn test_override_only_accepts_literal_loopback_and_sessions_cannot_alias_account() {
        assert!(test_endpoint("http://127.0.0.1:9012/v1"));
        for value in [
            "http://localhost:9012",
            "http://127.0.0.1:80@remote.invalid",
            "http://127.0.0.1:65536/",
            "http://127.0.0.1:0/",
            "https://remote.invalid",
        ] {
            assert!(!test_endpoint(value));
        }
        assert!(valid_session(A));
        for value in [ACCOUNT, ONCE, "", "./foo"] {
            assert!(!valid_session(value));
        }
    }

    #[tokio::test]
    async fn concurrent_sessions_reuse_their_own_child_and_route_by_call_id() {
        let pool = Pool::default();
        fixture(&pool, A, false);
        fixture(&pool, B, false);
        let mut a = begin(&pool, A).await;
        let mut b = begin(&pool, B).await;
        assert!(matches!(
            Lease::acquire(&pool, A, false),
            Err(StatusCode::CONFLICT)
        ));
        assert_eq!(receipt(&pool, "no such call").await, StatusCode::CONFLICT);
        assert_eq!(
            steer(
                State(pool.clone()),
                Json(Steer {
                    board: None,
                    notice: false,
                    session: A.into(),
                    text: "continue".into()
                })
            )
            .await,
            StatusCode::NO_CONTENT
        );
        assert_eq!(receipt(&pool, B).await, StatusCode::NO_CONTENT);
        assert_eq!(receipt(&pool, B).await, StatusCode::CONFLICT);
        assert_eq!(event(&mut b).await["kind"], "delta");
        assert_eq!(event(&mut b).await["text"], "1");
        assert_eq!(receipt(&pool, A).await, StatusCode::NO_CONTENT);
        assert_eq!(event(&mut a).await["text"], "continue");
        assert_eq!(event(&mut a).await["text"], "continue1");
        let mut again = begin(&pool, A).await;
        assert_eq!(receipt(&pool, A).await, StatusCode::NO_CONTENT);
        assert_eq!(event(&mut again).await["kind"], "delta");
        assert_eq!(event(&mut again).await["text"], "2");
    }

    #[tokio::test]
    async fn research_retirement_stops_only_the_consuming_conversation() {
        let pool = Pool::default();
        let a = Lease::acquire(&pool, A, false).unwrap();
        let b = Lease::acquire(&pool, B, false).unwrap();
        a.bind(&json!({"conversationId":B,"provider":"openai"}))
            .unwrap();
        b.bind(&json!({"conversationId":A,"provider":"deepseek"}))
            .unwrap();
        retire_chats(&pool, &json!([B]), None);
        assert!(!pool.lock().unwrap().contains_key(A));
        assert!(pool.lock().unwrap().contains_key(B));
        retire_provider(&pool, "deepseek");
        assert!(pool.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn retired_turn_reports_only_the_reason_and_does_not_restore_the_bridge() {
        for research in [true, false] {
            let pool = Pool::default();
            fixture(&pool, A, false);
            let lease = Lease::acquire(&pool, A, false).unwrap();
            lease
                .bind(&json!({"conversationId":B,"provider":"openai"}))
                .unwrap();
            let (tx, mut rx) = mpsc::channel(8);
            tokio::spawn(stream_turn(lease, tx, json!({"kind":"turn","session":A})));
            assert_eq!(event(&mut rx).await["kind"], "progress");
            assert_eq!(event(&mut rx).await["kind"], "call");
            let expected = if research {
                retire_chats(&pool, &json!([B]), None);
                "研究记录或授权已更新，本轮已停止。"
            } else {
                retire_provider(&pool, "openai");
                "模型连接或账号已更换，本轮已停止。"
            };
            assert_eq!(
                event(&mut rx).await,
                json!({"kind":"error","text":expected})
            );
            assert!(pool.lock().unwrap().is_empty());
            assert_eq!(receipt(&pool, A).await, StatusCode::CONFLICT);
        }
    }

    #[tokio::test]
    async fn explicit_close_or_disconnect_discards_the_pending_call() {
        let pool = Pool::default();
        fixture(&pool, A, false);
        let mut old = begin(&pool, A).await;
        assert_eq!(
            close(State(pool.clone()), Json(Close { session: A.into() })).await,
            StatusCode::NO_CONTENT
        );
        fixture(&pool, A, false);
        assert!(
            timeout(Duration::from_secs(2), old.recv())
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(receipt(&pool, A).await, StatusCode::CONFLICT);
        // Emptying the browser stream while a call is pending must free the slot.
        drop(begin(&pool, A).await);
        timeout(Duration::from_secs(2), async {
            while pool.lock().unwrap().contains_key(A) {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(receipt(&pool, A).await, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn logout_discards_only_subscription_sessions_and_filters_account_fields() {
        let pool = Pool::default();
        fixture(&pool, A, true);
        fixture(&pool, B, false);
        fixture(&pool, ACCOUNT, false);
        let result = account(
            State(pool.clone()),
            Json(Account {
                action: "logout".into(),
            }),
        )
        .await
        .unwrap()
        .0;
        assert_eq!(result, json!({"kind":"account","loggedIn":false}));
        let sessions = pool.lock().unwrap();
        assert!(!sessions.contains_key(A));
        assert!(sessions.contains_key(B));
    }
}

//! A worker sees only copies of explicitly submitted inputs. The project is
//! never mounted. File delivery is a separate user/agent-requested operation.
use crate::{
    ApiError,
    agent::{self, Pool},
    local,
    platform::{
        files,
        worker::{Workspace, open_output},
    },
    plugins::{self, INVALID, IO, Result},
};
use axum::{
    Json,
    extract::{Multipart, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::{Read, Write},
    time::Duration,
};
use tokio::time::{sleep, timeout};
pub const LIMIT: usize = 128 * 1024 * 1024;
const FAILURE: ApiError = ApiError(
    StatusCode::BAD_GATEWAY,
    "插件进程异常退出或结果不完整。原工程已保留。",
);
const DENIED: ApiError = ApiError(StatusCode::FORBIDDEN, "该插件没有声明这项操作或权限。");
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    generation: String,
    operation: String,
    instance: String,
    document: String,
    job: String,
    #[serde(default)]
    files: Vec<String>,
    params: Option<Value>,
    project_id: Option<String>,
    workbench: Option<String>,
    scope: Option<Scope>,
    destination: Option<String>,
    output: Option<String>,
    expected: Option<String>,
    actor: Option<String>,
    ticket: Option<String>,
}
#[derive(Deserialize, serde::Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Scope {
    Project { id: String },
    Standalone { id: String },
}
impl Scope {
    fn matches(&self, project: Option<&str>) -> bool {
        match self {
            Self::Standalone { id } => project.is_none() && plugins::valid_project(id),
            Self::Project { id } => project == Some(id.as_str()) && plugins::valid_project(id),
        }
    }
}
// A job never inherits a capability just because a package has compute or output.
// Direct workbench actions are legacy user input on the trusted same-origin GUI.
struct Access(Option<std::sync::Weak<Value>>);
impl Access {
    fn bind(pool: &Pool, req: &Request, project: Option<&str>, writing: bool) -> Result<Self> {
        if req.scope.as_ref().is_some_and(|s| !s.matches(project)) {
            return Err(DENIED);
        }
        match (req.actor.as_deref(), req.ticket.as_deref()) {
            (None | Some("human"), None) => Ok(Self(None)),
            (Some("agent"), Some(id)) => {
                let permit = Self(Some(agent::operation(pool, id).ok_or(DENIED)?));
                let val = permit.check()?;
                if req.scope.is_none()
                    || val["project"].as_str().filter(|s| !s.is_empty()) != project
                    || val["binding"]["scope"] != json!(req.scope)
                    || val["plugin"] != req.id
                    || val["operation"] != req.operation
                    || val["binding"]["generation"] != req.generation
                    || val["binding"]["document"] != req.document
                    // A save may invoke an isolated compute worker before the
                    // GUI produces the output blob. Only persist can name a target.
                    || !output_matches(&val, req.output.as_deref(),writing)
                {
                    return Err(DENIED);
                }
                Ok(permit)
            }
            _ => Err(DENIED),
        }
    }
    fn check(&self) -> Result<std::sync::Arc<Value>> {
        match &self.0 {
            Some(reference) => reference.upgrade().ok_or(DENIED),
            None => Ok(std::sync::Arc::new(Value::Null)),
        }
    }
}
fn output_matches(permit: &Value, requested: Option<&str>, writing: bool) -> bool {
    if !writing {
        return requested.is_none();
    }
    let Some(path) = permit["output"].as_str() else {
        return false;
    };
    requested == Some(path.strip_prefix("/work/").unwrap_or(path))
}

fn key(s: &str) -> bool {
    s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
}
async fn parse(form: &mut Multipart) -> Result<(Request, fs::File)> {
    let field = form
        .next_field()
        .await
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    if field.name() != Some("request") {
        return Err(INVALID);
    }
    let req: Request =
        serde_json::from_slice(&field.bytes().await.map_err(|_| INVALID)?).map_err(|_| INVALID)?;
    if !key(&req.instance)
        || !key(&req.document)
        || !key(&req.job)
        || req.files.len() > 512
        || req.files.iter().any(|s| {
            s.is_empty()
                || s.len() > 512
                || s.contains(['/', '\\'])
                || s.chars().any(char::is_control)
        })
    {
        return Err(INVALID);
    }
    let lease = plugins::lease(&req.id, false)?;
    Ok((req, lease))
}
async fn part(form: &mut Multipart, mut file: fs::File) -> Result<()> {
    let mut f = form
        .next_field()
        .await
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    if f.name() != Some("file") {
        return Err(INVALID);
    }
    while let Some(chunk) = f.chunk().await.map_err(|_| INVALID)? {
        file.write_all(&chunk).map_err(|_| IO)?
    }
    Ok(())
}
// A rejected multipart request can still have a body in flight. Draining
// the bounded stream allows the caller to receive the original status code
// instead of racing an early connection reset. Rejected bytes never hit disk.
async fn finish(form: &mut Multipart, response: Result<Json<Value>>) -> Result<Json<Value>> {
    if response.is_err() {
        let _ = timeout(Duration::from_secs(2), async {
            while let Ok(Some(mut field)) = form.next_field().await {
                while let Ok(Some(_)) = field.chunk().await {}
            }
        })
        .await;
    }
    response
}
pub async fn run(State(pool): State<Pool>, mut form: Multipart) -> Result<Json<Value>> {
    let result = compute(&pool, &mut form).await;
    finish(&mut form, result).await
}
async fn compute(pool: &Pool, form: &mut Multipart) -> Result<Json<Value>> {
    let (req, _guard) = parse(form).await?;
    let permit = Access::bind(pool, &req, req.workbench.as_deref(), false)?;
    let (dir, m) = plugins::active(&req.id, &req.generation, req.workbench.as_deref())?;
    if !m.permits("compute")
        || (!req.files.is_empty() && !m.permits("input"))
        || !m.operations.iter().any(|op| op.id == req.operation)
        || req.output.is_some()
        || req.destination.is_some()
        || req.project_id.is_some()
    {
        return Err(DENIED);
    }
    let job = Workspace::create().map_err(|_| IO)?;
    for i in 0..req.files.len() {
        let file = fs::File::create_new(job.path().join(format!("input-{i}"))).map_err(|_| IO)?;
        part(form, file).await?;
    }
    if form.next_field().await.map_err(|_| INVALID)?.is_some() {
        return Err(INVALID);
    }
    let request = json!({"operation":req.operation,"params":req.params,"files":req.files,"instance":req.instance,"document":req.document,"job":req.job});
    fs::write(
        job.path().join("request.json"),
        serde_json::to_vec(&request).map_err(|_| INVALID)?,
    )
    .map_err(|_| IO)?;
    plugins::verify_worker(&dir, &req.id).await?;
    let outcome = timeout(Duration::from_secs(300), async {
        permit.check()?;
        let mut worker = job.start(&dir, &[] as &[&str]).map_err(|_| {
            ApiError(
                StatusCode::SERVICE_UNAVAILABLE,
                "无法启动隔离环境，插件未运行。",
            )
        })?;
        let receipt = loop {
            if permit.0.is_some() {
                permit.check()?;
            }
            if let Some(receipt) = worker.poll().map_err(|_| FAILURE)? {
                break receipt;
            }
            sleep(Duration::from_millis(20)).await;
        };
        if !receipt.status.success() {
            return Err(FAILURE);
        }
        // Diagnostics are bounded locally. Never echo arbitrary stderr into the Agent.
        drop((receipt.stdout, receipt.stderr));
        let mut bytes = Vec::new();
        open_output(&job.path().join("response.json"))
            .map_err(|_| FAILURE)?
            .take((LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| IO)?;
        if bytes.len() > LIMIT {
            return Err(FAILURE);
        }
        let result: Value = serde_json::from_slice(&bytes).map_err(|_| FAILURE)?;
        if !result.is_object() {
            return Err(FAILURE);
        }
        permit.check()?;
        Ok(Json(result))
    })
    .await;
    job.close().map_err(|_| IO)?;
    outcome.map_err(|_| ApiError(StatusCode::GATEWAY_TIMEOUT, "计算超时，已停止此任务。"))?
}
pub async fn save(State(pool): State<Pool>, mut form: Multipart) -> Result<Json<Value>> {
    let result = persist(&pool, &mut form).await;
    finish(&mut form, result).await
}
async fn persist(pool: &Pool, form: &mut Multipart) -> Result<Json<Value>> {
    let (req, _guard) = parse(form).await?;
    let permit = Access::bind(pool, &req, req.project_id.as_deref(), true)?;
    let (_, m) = plugins::active(&req.id, &req.generation, req.project_id.as_deref())?;
    let mode = m
        .operations
        .iter()
        .find(|op| op.id == req.operation && matches!(op.mode.as_str(), "save" | "export"))
        .ok_or(DENIED)?
        .mode
        .as_str();
    if !m.permits("output")
        || req.workbench.is_some()
        || req.destination.is_some() != matches!(req.scope, Some(Scope::Standalone { .. }))
        || req.destination.is_none() && req.project_id.is_none()
    {
        return Err(DENIED);
    }
    let area = Workspace::create().map_err(|_| IO)?;
    let tmp = area.path().join("result");
    let writer = files::create_private(&tmp, false).map_err(|_| IO)?;
    part(form, writer).await?;
    if form.next_field().await.map_err(|_| INVALID)?.is_some() {
        return Err(INVALID);
    }
    let info = {
        let proof = permit.check()?;
        json!({"source":tmp,"projectId":req.project_id,"path":req.output,"expected":req.expected,
            "scope":req.scope,"plugin":req.id,"document":req.document,"instance":req.instance,
            "generation":req.generation,"operation":req.operation,"job":req.job,"mode":mode,
            "destination":req.destination,
            "chat":proof["chat"],"epoch":proof["binding"]["epoch"],"expiry":proof["binding"]["expiry"]})
    };
    let result = local::invoke("persist", info).await.map_err(|_| IO);
    area.close().map_err(|_| IO)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "42a1363a-7fab-4147-803e-ea0d4482e47f";
    const B: &str = "eca6512f-91a3-439e-99ae-f75b5f8c9afa";

    #[test]
    fn compute_never_sees_the_delegated_output_and_only_persist_can_use_it() {
        let permit = json!({"output":"/work/document.dat"});
        assert!(output_matches(&permit, None, false));
        assert!(!output_matches(&permit, Some("document.dat"), false));
        assert!(!output_matches(&permit, None, true));
        assert!(!output_matches(&permit, Some("other"), true));
        assert!(output_matches(&permit, Some("document.dat"), true));
        assert!(!output_matches(&Value::Null, None, true));
    }

    #[test]
    fn a_standalone_job_never_resolves_a_project_even_with_the_same_id() {
        let independent = Scope::Standalone { id: A.into() };
        let project = Scope::Project { id: A.into() };
        assert!(independent.matches(None));
        assert!(!independent.matches(Some(A)));
        assert!(project.matches(Some(A)));
        assert!(!project.matches(Some(B)));
        assert!(!project.matches(None));
        assert!(!Scope::Standalone { id: "".into() }.matches(None));
        assert!(
            serde_json::from_value::<Scope>(json!({"kind":"standalone","id":A,"project":B}))
                .is_err()
        );
    }
}

//! Private requests from the leased Node bridge. This isn't an HTTP endpoint.
//! The browser cannot set the source fd, project id or approval for a mutation.
use super::*;
use crate::platform::BridgeProcess;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

impl Stage {
    fn preview(&self) -> Value {
        let m = &self.manifest;
        json!({"id":m.id,"name":m.name,"version":m.version,"author":m.author,
           "permissions":m.permissions,"digest":self.digest,
           "operations":m.operations.len(),"protocol":1,"platform":"linux-x64"})
    }
}

#[derive(Deserialize)]
pub struct Source {
    id: Option<String>,
}
pub async fn preview(Query(source): Query<Source>, bytes: Bytes) -> Result<Json<Value>> {
    tokio::task::spawn_blocking(move || {
        let checked = if let Some(id) = source.id {
            let p = package(&id)?;
            stage(&p.verified()?, Some(&p))?
        } else {
            stage(&bytes, None)?
        };
        Ok(Json(checked.preview()))
    })
    .await
    .map_err(|_| IO)?
}

// Optional data-only asset for v1 archives. Never interpolate third party
// markup. The browser decodes a bounded PNG in an image context.
pub(super) fn artwork(dir: &Path) -> Option<Vec<u8>> {
    let data = read_file(&dir.join("icon.png"), 128 << 10)?;
    if data.len() < 33 || data[..16] != *b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" {
        return None;
    }
    for index in [16, 20] {
        let size = u32::from_be_bytes(data[index..index + 4].try_into().ok()?);
        if !(1..=512).contains(&size) {
            return None;
        }
    }
    Some(data)
}
pub async fn icon(
    UrlPath((id, generation)): UrlPath<(String, String)>,
) -> Result<impl axum::response::IntoResponse> {
    let _guard = lease(&id, false)?;
    let dir = root(false)?.join(&id);
    if installed(&dir, &id).ok_or(STALE)?.generation != generation {
        return Err(STALE);
    }
    Ok((
        [(header::CONTENT_TYPE, "image/png")],
        artwork(&dir).ok_or(MANIFEST)?,
    ))
}

struct Cancel(Arc<AtomicBool>);
impl Drop for Cancel {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
fn required<'a>(data: &'a Value, key: &str) -> Result<&'a str> {
    data[key].as_str().ok_or(INVALID)
}
fn file_bytes(mut f: File) -> Result<Vec<u8>> {
    let len = f.metadata().map_err(|_| PACKAGE)?.len();
    if len == 0 || len > MAX_ARCHIVE as u64 {
        return Err(PACKAGE);
    }
    let mut bytes = Vec::with_capacity(len as usize);
    (&mut f)
        .take(len + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| PACKAGE)?;
    if bytes.len() != len as usize {
        return Err(STALE);
    }
    Ok(bytes)
}
fn dispatch(
    req: Value,
    project: Option<String>,
    file: Option<File>,
    live: Arc<AtomicBool>,
) -> Result<Value> {
    let is_live = || live.load(Ordering::Acquire);
    let action = required(&req, "action")?;
    if !is_live() {
        return Err(STALE);
    }
    if action == "authorize" {
        let id = required(&req, "plugin")?;
        let _guard = lease(id, false)?;
        let info = root(false)
            .ok()
            .and_then(|root| installed(&root.join(id), id))
            .filter(|p| p.enabled)
            .ok_or(ApiError(StatusCode::NOT_FOUND, "当前插件未安装或已停用。"))?;
        let (_, m) = active(id, &info.generation, project.as_deref())?;
        let op = m
            .operations
            .iter()
            .find(|o| o.id == req["operation"])
            .ok_or(INVALID)?;
        return Ok(
            json!({"generation":info.generation,"mode":op.mode,"permissions":m.permissions,"digest":info.digest}),
        );
    }
    if matches!(action, "inspect" | "install" | "update") {
        let staged = if let Some(fd) = file {
            stage(&file_bytes(fd)?, None)?
        } else {
            let pkg = package(required(&req, "plugin")?)?;
            stage(&pkg.verified()?, Some(&pkg))?
        };
        let summary = staged.preview();
        if action == "inspect" {
            return Ok(summary);
        }
        if required(&req, "digest")? != staged.digest
            || required(&req, "plugin")? != staged.manifest.id
        {
            return Err(STALE);
        }
        let generation = if action == "update" {
            Some(required(&req, "generation")?.to_owned())
        } else {
            None
        };
        staged.commit(generation, Some(project.ok_or(INVALID)?), false, is_live)?;
        return Ok(summary);
    }
    let change = match action {
        "enable" => Action::Enable,
        "include" => Action::Include,
        "exclude" => Action::Exclude,
        "disable" => Action::Disable,
        "uninstall" => Action::Uninstall,
        _ => return Err(INVALID),
    };
    if !is_live() {
        return Err(STALE);
    }
    Mutation {
        id: required(&req, "plugin")?.to_owned(),
        action: change,
        generation: Some(required(&req, "generation")?.to_owned()),
        sha256: None,
        disabled: false,
        project: Some(project.ok_or(INVALID)?),
    }
    .apply()?;
    Ok(json!({}))
}

async fn execute(process: &BridgeProcess, req: Value, project: Option<String>) -> Result<Value> {
    if req["action"] == "registry" {
        return Ok(status().await.0);
    }
    let file = if let Some(value) = req.get("fd") {
        let fd = u32::try_from(value.as_u64().ok_or(INVALID)?).map_err(|_| INVALID)?;
        Some(process.package_file(fd).map_err(|_| PACKAGE)?)
    } else {
        None
    };
    let cancel = Cancel(Arc::new(AtomicBool::new(true)));
    let live = cancel.0.clone();
    // Dropping the leased turn during a long unpack cancels the final exchange.
    tokio::task::spawn_blocking(move || dispatch(req, project, file, live))
        .await
        .map_err(|_| IO)?
}
pub(crate) async fn host(process: &BridgeProcess, req: Value, project: Option<String>) -> Value {
    match execute(process, req, project).await {
        Ok(data) => json!({"ok":true,"data":data}),
        Err(error) => {
            let code = match error.1 {
                s if s == BUSY.1 => "busy",
                s if s == STALE.1 => "stale",
                s if s == MANIFEST.1 => "incompatible",
                s if s == PACKAGE.1 => "invalid_package",
                _ if error.0 == StatusCode::NOT_FOUND => "plugin_missing",
                _ if error.0 == StatusCode::FORBIDDEN => "forbidden",
                _ if error.0 == StatusCode::CONFLICT => "conflict",
                _ => "unavailable",
            };
            json!({"ok":false,"code":code})
        }
    }
}

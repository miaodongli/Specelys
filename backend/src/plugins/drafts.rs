//! Recovery copies are opaque local documents. They never enter a library
//! response, an Agent job, a model-visible directory or a project.
use super::{INVALID, Result, active, installed, lease, token, valid_id, valid_project};
use crate::{
    ApiError,
    integrity::digest,
    jobs::{LIMIT, Scope},
    platform::files,
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Multipart},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const IO: ApiError = ApiError(
    StatusCode::INSUFFICIENT_STORAGE,
    "恢复草稿写入失败，请检查本机磁盘空间和权限。上次成功版本仍保留。",
);
const CONFLICT: ApiError = ApiError(
    StatusCode::CONFLICT,
    "草稿已被另一页面更新或工程已变化，请保留当前工程并另存。",
);
const DAMAGED: ApiError = ApiError(
    StatusCode::UNPROCESSABLE_ENTITY,
    "恢复副本损坏或不完整。原件已保留，请尝试较早版本。",
);
const CHANGED: ApiError = ApiError(
    StatusCode::CONFLICT,
    "插件安装内容已变化，请使用原版本恢复。草稿未删除。",
);
const INDEX_MAX: u64 = 16 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct View {
    zoom: f64,
    x: f64,
    y: f64,
    selection: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Meta {
    id: String,
    scope: Scope,
    plugin: String,
    generation: String,
    format: String,
    version: u64,
    extension: String,
    origin: bool,
    width: u32,
    expanded: bool,
    selected: bool,
    position: u32,
    view: Option<View>,
}

impl Meta {
    fn valid(&self) -> bool {
        valid_project(&self.id)
            && scope_valid(&self.scope)
            && valid_id(&self.plugin)
            && nonce(&self.generation)
            && matches!(self.format.as_str(), "draft/1" | "native")
            && self.version <= 9_007_199_254_740_991
            && self.position < 1024
            && self.width <= 12000
            && !self.extension.is_empty()
            && self.extension.len() <= 32
            && self
                .extension
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
            && self.view.as_ref().is_none_or(|v| {
                v.zoom > 0.0
                    && v.zoom < 1e6
                    && v.x.abs() <= 1e9
                    && v.y.abs() <= 1e9
                    && v.selection.len() <= 64
                    && v.selection.iter().all(|id| valid_project(id))
            })
    }
}
fn scope_valid(scope: &Scope) -> bool {
    match scope {
        Scope::Project { id } | Scope::Standalone { id } => valid_project(id),
    }
}
fn nonce(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Record {
    meta: Meta,
    package: String,
    revision: String,
    sequence: u64,
    saved_at: u64,
    size: usize,
    hash: String,
}
impl Record {
    fn path(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.{}.blob", self.meta.id, self.revision))
    }
    fn body(&self, dir: &Path) -> Result<Vec<u8>> {
        let bytes = files::read_file(&self.path(dir), self.size as u64).ok_or(DAMAGED)?;
        if bytes.len() != self.size || digest(&bytes) != self.hash {
            return Err(DAMAGED);
        }
        Ok(bytes)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    checksum: String,
    record: Record,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Put {
    meta: Meta,
    expected: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Key {
    id: String,
    scope: Scope,
    plugin: String,
    generation: String,
    revision: String,
}

fn path(dir: &Path, id: &str, index: usize) -> PathBuf {
    dir.join(format!("{id}.{index}.json"))
}
fn metadata(dir: &Path, id: &str, index: usize) -> Result<Option<Record>> {
    let file = path(dir, id, index);
    if !file.try_exists().map_err(|_| IO)? {
        return Ok(None);
    }
    let bytes = files::read_file(&file, INDEX_MAX).ok_or(DAMAGED)?;
    let env: Envelope = serde_json::from_slice(&bytes).map_err(|_| DAMAGED)?;
    let r = env.record;
    if r.meta.id != id
        || !r.meta.valid()
        || !nonce(&r.revision)
        || r.sequence == 0
        || r.size == 0
        || r.size > LIMIT
        || digest(&serde_json::to_vec(&r).map_err(|_| DAMAGED)?) != env.checksum
    {
        return Err(DAMAGED);
    }
    Ok(Some(r))
}

// The two independently sealed indices alternate. The old one is valid
// throughout the write, including loss of power between the two fsyncs.
fn versions(dir: &Path, id: &str) -> (Vec<Record>, bool) {
    let mut records = vec![];
    let mut damaged = false;
    for slot in 0..2 {
        match metadata(dir, id, slot) {
            Ok(Some(r)) => records.push(r),
            Ok(None) => (),
            Err(_) => damaged = true,
        }
    }
    records.sort_by_key(|r| std::cmp::Reverse(r.sequence));
    (records, damaged)
}
fn root() -> Result<(PathBuf, File)> {
    let dir = files::state_dir("recovery-v1", true).map_err(|_| IO)?;
    files::require_private(&dir).map_err(|_| IO)?;
    let lock = files::lock_file(&dir.join(".writer")).map_err(|_| IO)?;
    lock.lock().map_err(|_| IO)?;
    Ok((dir, lock))
}

fn authorized(plugin: &str, generation: &str, scope: &Scope) -> Result<(String, File)> {
    if !valid_id(plugin) || !nonce(generation) || !scope_valid(scope) {
        return Err(INVALID);
    }
    let guard = lease(plugin, false)?;
    let project = match scope {
        Scope::Project { id } => Some(id.as_str()),
        Scope::Standalone { .. } => None,
    };
    let (path, manifest) = active(plugin, generation, project)?;
    if !manifest.permits("input") || !manifest.permits("output") {
        return Err(INVALID);
    }
    let descriptor = installed(&path, plugin).ok_or(CHANGED)?;
    Ok((descriptor.digest, guard))
}
fn sync(dir: &Path) -> Result<()> {
    File::open(dir).and_then(|f| f.sync_all()).map_err(|_| IO)
}
fn publish(dir: &Path, to: &Path, data: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| IO)?;
    file.write_all(data).map_err(|_| IO)?;
    file.as_file().sync_all().map_err(|_| IO)?;
    file.persist(to).map_err(|_| IO)?;
    sync(dir)
}
fn commit(dir: &Path, request: Put, package: String, body: &[u8]) -> Result<Record> {
    let Put { meta, expected } = request;
    if !meta.valid() || body.is_empty() || body.len() > LIMIT {
        return Err(INVALID);
    }
    let (rows, damaged) = versions(dir, &meta.id);
    if damaged {
        return Err(DAMAGED);
    }
    let head = rows.first();
    if head.map(|r| &r.revision) != expected.as_ref()
        || head.is_some_and(|r| {
            r.package != package
                || r.meta.plugin != meta.plugin
                || r.meta.scope != meta.scope
                || r.meta.format != meta.format
        })
    {
        return Err(CONFLICT);
    }
    let sequence = head
        .map_or(0, |r| r.sequence)
        .checked_add(1)
        .ok_or(INVALID)?;
    let record = Record {
        meta,
        package,
        revision: token()?,
        sequence,
        saved_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| IO)?
            .as_millis() as u64,
        size: body.len(),
        hash: digest(body),
    };
    let slot = (sequence % 2) as usize;
    let envelope = Envelope {
        checksum: digest(&serde_json::to_vec(&record).map_err(|_| IO)?),
        record: record.clone(),
    };
    let index = serde_json::to_vec(&envelope).map_err(|_| IO)?;
    if index.len() > INDEX_MAX as usize {
        return Err(INVALID);
    }
    // Avoid replacing the only good fallback when a primary has been damaged.
    if rows.len() > 1 {
        rows[0].body(dir)?;
    }
    let blob = record.path(dir);
    if let Err(error) = publish(dir, &blob, body) {
        // This random revision has never appeared in an index.
        let _ = fs::remove_file(&blob);
        return Err(error);
    }
    if let Err(error) = publish(dir, &path(dir, &record.meta.id, slot), &index) {
        // Directory sync can fail *after* an atomic rename. Remove an orphan
        // only when the readable index proves this revision is unreferenced.
        if let Ok(current) = metadata(dir, &record.meta.id, slot)
            && current.is_none_or(|c| c.revision != record.revision)
        {
            let _ = fs::remove_file(&blob);
        }
        return Err(error);
    }
    if let Some(previous) = rows.get(1) {
        let _ = fs::remove_file(previous.path(dir));
    }
    Ok(record)
}

fn read_record(dir: &Path, key: &Key) -> Result<Record> {
    if !valid_project(&key.id) || !nonce(&key.revision) {
        return Err(INVALID);
    }
    let (rows, _) = versions(dir, &key.id);
    rows.into_iter()
        .find(|r| {
            r.meta.scope == key.scope && r.meta.plugin == key.plugin && r.revision == key.revision
        })
        .ok_or(CONFLICT)
}

fn discard(dir: &Path, key: &Key) -> Result<()> {
    if !valid_project(&key.id) {
        return Err(INVALID);
    }
    let (rows, damaged) = versions(dir, &key.id);
    if damaged {
        return Err(DAMAGED);
    }
    if rows.first().is_none_or(|r| {
        r.revision != key.revision || r.meta.plugin != key.plugin || r.meta.scope != key.scope
    }) {
        return Err(CONFLICT);
    }
    // Remove the fallback first. A failed discard cannot resurrect an older version.
    for record in rows.iter().rev() {
        fs::remove_file(path(dir, &key.id, (record.sequence % 2) as usize)).map_err(|_| IO)?;
        sync(dir)?;
        let _ = fs::remove_file(record.path(dir));
    }
    sync(dir)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|_| IO)?
}
async fn list() -> Result<Json<Value>> {
    blocking(|| {
        let (dir, _lock) = root()?;
        let mut ids = BTreeSet::new();
        for file in fs::read_dir(&dir).map_err(|_| IO)?.flatten() {
            let name = file.file_name();
            let name = name.to_string_lossy();
            if let Some(id) = name
                .strip_suffix(".0.json")
                .or_else(|| name.strip_suffix(".1.json"))
                && valid_project(id)
            {
                ids.insert(id.to_owned());
            }
        }
        let mut items = vec![];
        let mut damaged = 0;
        for id in ids {
            let (records, bad) = versions(&dir, &id);
            if bad {
                damaged += 1
            }
            if !records.is_empty() {
                items.push(json!({"versions":records,"damaged":bad}));
            }
        }
        Ok(Json(json!({"items":items,"damaged":damaged})))
    })
    .await
}
async fn put(mut form: Multipart) -> Result<Json<Record>> {
    let request: Put;
    let body: Bytes;
    {
        let field = form
            .next_field()
            .await
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        if field.name() != Some("request") {
            return Err(INVALID);
        }
        let bytes = field.bytes().await.map_err(|_| INVALID)?;
        if bytes.len() > INDEX_MAX as usize {
            return Err(INVALID);
        }
        request = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        if !request.meta.valid() {
            return Err(INVALID);
        }
        let field = form
            .next_field()
            .await
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        if field.name() != Some("file") {
            return Err(INVALID);
        }
        body = field.bytes().await.map_err(|_| INVALID)?;
    }
    if form.next_field().await.map_err(|_| INVALID)?.is_some() {
        return Err(INVALID);
    }
    blocking(move || {
        let m = &request.meta;
        let (package, _lease) = authorized(&m.plugin, &m.generation, &m.scope)?;
        let (dir, _lock) = root()?;
        commit(&dir, request, package, &body).map(Json)
    })
    .await
}
async fn read(Json(key): Json<Key>) -> Result<Response> {
    blocking(move || {
        let (package, _lease) = authorized(&key.plugin, &key.generation, &key.scope)?;
        let (dir, _lock) = root()?;
        let record = read_record(&dir, &key)?;
        if record.package != package {
            return Err(CHANGED);
        }
        let bytes = record.body(&dir)?;
        Ok(([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response())
    })
    .await
}
async fn remove(Json(key): Json<Key>) -> Result<Json<Value>> {
    blocking(move || {
        let (dir, _lock) = root()?;
        discard(&dir, &key)?;
        Ok(Json(json!({"ok":true})))
    })
    .await
}
pub(crate) fn routes() -> Router {
    Router::new()
        .route("/api/drafts", get(list))
        .route(
            "/api/drafts/read",
            post(read).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/api/drafts/remove",
            post(remove).layer(DefaultBodyLimit::max(4096)),
        )
        .route(
            "/api/drafts/put",
            post(put).layer(DefaultBodyLimit::max(LIMIT + 65536)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "ee5720d7-8f5c-487a-84ef-a32198482cc8";
    fn meta() -> Meta {
        Meta {
            id: ID.to_owned(),
            scope: Scope::Project { id: ID.to_owned() },
            plugin: "demo".into(),
            generation: "e".repeat(32),
            format: "draft/1".into(),
            extension: "test".into(),
            version: 5,
            origin: false,
            width: 371,
            expanded: true,
            selected: true,
            position: 0,
            view: None,
        }
    }
    fn push(dir: &Path, expected: Option<&Record>, data: &[u8]) -> Result<Record> {
        let mut meta = meta();
        if let Some(prev) = expected {
            meta.version = prev.meta.version + 1
        }
        commit(
            dir,
            Put {
                meta,
                expected: expected.map(|row| row.revision.clone()),
            },
            "c".repeat(64),
            data,
        )
    }
    fn key(r: &Record) -> Key {
        Key {
            id: ID.to_owned(),
            scope: r.meta.scope.clone(),
            plugin: r.meta.plugin.clone(),
            generation: r.meta.generation.clone(),
            revision: r.revision.clone(),
        }
    }
    #[test]
    fn stale_writer_and_cross_scope_cannot_replace_or_delete() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        let one = push(d, None, b"alpha").unwrap();
        let two = push(d, Some(&one), b"beta").unwrap();
        assert!(push(d, Some(&one), b"stale").is_err());
        assert!(discard(d, &key(&one)).is_err());
        let mut other = key(&two);
        other.scope = Scope::Standalone { id: ID.into() };
        assert!(discard(d, &other).is_err());
        assert!(read_record(d, &other).is_err());
        let mut invalid = key(&two);
        invalid.id = "../temp".into();
        assert!(read_record(d, &invalid).is_err());
        assert_eq!(
            read_record(d, &key(&two)).unwrap().body(d).unwrap(),
            b"beta"
        );
        let three = push(d, Some(&two), b"new").unwrap();
        assert!(!one.path(d).exists());
        assert_eq!(versions(d, ID).0.len(), 2);
        discard(d, &key(&three)).unwrap();
        assert!(versions(d, ID).0.is_empty());
        assert!(push(d, Some(&three), b"late").is_err());
    }
    #[test]
    fn changed_package_and_damaged_latest_preserve_fallback() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        let one = push(d, None, b"recoverable").unwrap();
        let two = push(d, Some(&one), b"latest").unwrap();
        let request = Put {
            meta: meta(),
            expected: Some(two.revision.clone()),
        };
        assert!(commit(d, request, "b".repeat(64), b"another package").is_err());
        fs::write(two.path(d), b"broken").unwrap();
        assert!(two.body(d).is_err());
        assert!(push(d, Some(&two), b"replacement").is_err());
        assert_eq!(one.body(d).unwrap(), b"recoverable");
        fs::write(path(d, ID, 0), b"incomplete").unwrap();
        let (copies, damage) = versions(d, ID);
        assert!(damage);
        assert_eq!(copies.len(), 1);
        assert_eq!(copies[0].body(d).unwrap(), b"recoverable");
    }
    #[test]
    fn large_opaque_body_stays_private_and_out_of_the_index() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        let mut payload = vec![0x9a; 8 * 1024 * 1024];
        let marker = b"PRIVATE_EDIT_191";
        payload[..marker.len()].copy_from_slice(marker);
        let first = push(d, None, &payload).unwrap();
        let permissions = fs::metadata(first.path(d)).unwrap().permissions().mode();
        assert_eq!(permissions & 0o077, 0);
        assert_eq!(first.body(d).unwrap(), payload);
        let index = fs::read_to_string(path(d, ID, 1)).unwrap();
        assert!(!index.contains("PRIVATE_EDIT_191"));
        assert!(push(d, Some(&first), &[]).is_err());
        assert_eq!(versions(d, ID).0.len(), 1);
        assert!(first.body(d).is_ok());
    }
    #[test]
    fn index_write_failure_cannot_destroy_committed_data() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        let one = push(d, None, b"only copy").unwrap();
        // Fail exactly at the next metadata replacement.
        fs::create_dir(path(d, ID, 0)).unwrap();
        assert!(publish(d, &path(d, ID, 0), b"uncommitted").is_err());
        assert!(push(d, Some(&one), b"attempt").is_err());
        assert_eq!(one.body(d).unwrap(), b"only copy");
    }
}

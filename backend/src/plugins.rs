//! The catalog is external. Installed manifests remain usable when it is absent.
//! The GUI and jobs must present the exact activation that granted access.
mod dispatch;
pub(crate) mod drafts;
use crate::integrity::digest;
use crate::{
    ApiError,
    platform::{
        files::{self, read_file},
        scratch::{self, Scratch},
    },
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path as UrlPath, Query},
    http::{StatusCode, header},
    response::Html,
};
pub(crate) use dispatch::host;
pub use dispatch::{icon, preview};
use flate2::bufread::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    env,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
};

pub(super) const IO: ApiError = ApiError(
    StatusCode::INTERNAL_SERVER_ERROR,
    "无法操作本机插件目录，请检查目录权限及磁盘空间。",
);
pub(super) const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "插件操作或参数无效。");
const BUSY: ApiError = ApiError(
    StatusCode::CONFLICT,
    "插件仍有任务在运行，请停止或等待任务结束。",
);
const PACKAGE: ApiError = ApiError(
    StatusCode::UNPROCESSABLE_ENTITY,
    "插件包损坏、内容不完整或校验失败，未更改原安装。",
);
const MANIFEST: ApiError = ApiError(
    StatusCode::UNPROCESSABLE_ENTITY,
    "插件清单缺失、入口不完整或不兼容 SPS 协议 v1。",
);
const GUI_TOO_LARGE: ApiError = ApiError(
    StatusCode::UNPROCESSABLE_ENTITY,
    "插件界面 index.html 超过 32 MiB，未更改原安装。",
);
const UNMANAGED: ApiError = ApiError(
    StatusCode::CONFLICT,
    "目标目录不是 SPS 管理的插件，已保留原目录。",
);
const STALE: ApiError = ApiError(
    StatusCode::CONFLICT,
    "插件已停用、卸载或版本已变，请重新打开。",
);
const MARKER: &str = ".sps-installed.json";
pub const MAX_ARCHIVE: usize = 512 * 1024 * 1024;
const MAX_GUI_BYTES: u64 = 32 << 20;
pub(super) type Result<T> = std::result::Result<T, ApiError>;

pub fn valid_id(id: &str) -> bool {
    id.len() <= 64
        && id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        && id
            .bytes()
            .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == b'-' || x == b'_')
}
fn version(s: &str) -> Option<[u32; 3]> {
    let mut it = s.split('.');
    let mut nums = [0; 3];
    for n in &mut nums {
        let part = it.next()?;
        *n = part.parse().ok()?;
        if part != n.to_string() {
            return None;
        }
    }
    it.next().is_none().then_some(nums)
}
fn short(s: &str, n: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= n && !s.chars().any(char::is_control)
}
fn token() -> Result<String> {
    let bytes = files::nonce().map_err(|_| IO)?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}
#[derive(Clone, Deserialize, Serialize)]
struct Package {
    id: String,
    name: String,
    description: String,
    version: String,
    #[serde(default)]
    author: String,
    size: u64,
    sha256: String,
}
impl Package {
    fn filename(&self) -> String {
        format!("{}-{}.tar.gz", self.id, self.version)
    }
    fn store(&self) -> Option<PathBuf> {
        Some(catalog_file()?.parent()?.join(self.filename()))
    }
    fn valid(&self) -> bool {
        valid_id(&self.id)
            && short(&self.name, 80)
            && short(&self.description, 320)
            && version(&self.version).is_some()
            && self.size > 0
            && self.size <= MAX_ARCHIVE as u64
            && self.sha256.len() == 64
            && self.sha256.bytes().all(|x| x.is_ascii_hexdigit())
    }
    fn verified(&self) -> Result<Vec<u8>> {
        let bytes = read_file(&self.store().ok_or(PACKAGE)?, self.size).ok_or(PACKAGE)?;
        if bytes.len() as u64 != self.size || digest(&bytes) != self.sha256 {
            return Err(PACKAGE);
        }
        Ok(bytes)
    }
}
fn catalog_file() -> Option<PathBuf> {
    env::var_os("SPS_PLUGIN_CATALOG")
        .map(PathBuf::from)
        .or_else(|| Some(files::state_path()?.join("market/catalog.json")))
}
fn catalog() -> BTreeMap<String, Package> {
    let Some(bytes) = catalog_file().and_then(|p| read_file(&p, 4 << 20)) else {
        return BTreeMap::new();
    };
    let items: Vec<Package> = serde_json::from_slice(&bytes).unwrap_or_default();
    let mut entries = BTreeMap::new();
    for p in items {
        if !p.valid() || entries.insert(p.id.clone(), p).is_some() {
            return BTreeMap::new();
        }
    }
    entries
}
fn package(id: &str) -> Result<Package> {
    catalog().remove(id).ok_or(INVALID)
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Protocol {
    min: u32,
    max: u32,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Operation {
    pub id: String,
    title: String,
    description: String,
    pub mode: String,
    input: Value,
    returns: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    id: String,
    version: String,
    protocol: Protocol,
    name: String,
    description: String,
    #[serde(default)]
    author: String,
    gui: String,
    worker: String,
    pub permissions: Vec<String>,
    pub operations: Vec<Operation>,
}
impl Manifest {
    fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        let mut perms = HashSet::new();
        valid_id(&self.id)
            && version(&self.version).is_some()
            && self.protocol.min == 1
            && self.protocol.max >= 1
            && short(&self.name, 80)
            && short(&self.description, 320)
            && self.author.chars().count() <= 80
            && self.gui == "index.html"
            && self.worker == "run"
            && self
                .permissions
                .iter()
                .all(|s| matches!(s.as_str(), "compute" | "input" | "output") && perms.insert(s))
            && !self.operations.is_empty()
            && self.operations.len() <= 256
            && self.operations.iter().all(|op| {
                ids.insert(&op.id)
                    && op.id.len() <= 96
                    && op.id.split('.').all(valid_id)
                    && short(&op.title, 100)
                    && short(&op.description, 800)
                    && op.input.is_object()
                    && short(&op.returns, 500)
                    && match op.mode.as_str() {
                        "read" | "action" => true,
                        "open" => self.permits("input"),
                        "save" | "export" => self.permits("output"),
                        _ => false,
                    }
            })
    }
    pub fn permits(&self, name: &str) -> bool {
        self.permissions.iter().any(|s| s == name)
    }
    fn load(path: &Path) -> Result<Self> {
        let raw = read_file(&path.join("sps.json"), 512 << 10).ok_or(MANIFEST)?;
        let m: Self = serde_json::from_slice(&raw).map_err(|_| MANIFEST)?;
        if !m.valid() || !files::executable(&path.join("run")) {
            return Err(MANIFEST);
        }
        let page = path
            .join("index.html")
            .symlink_metadata()
            .map_err(|_| MANIFEST)?;
        if !page.is_file() || page.len() == 0 {
            return Err(MANIFEST);
        }
        if page.len() > MAX_GUI_BYTES {
            return Err(GUI_TOO_LARGE);
        }
        Ok(m)
    }
}
pub(crate) fn recover() {
    if let Ok(base) = root(false) {
        files::recover_exchange(&base);
        scratch::recover(&base, scratch::PACKAGE);
    }
}
fn root(create: bool) -> Result<PathBuf> {
    files::state_dir("plugins-v1", create).map_err(|_| IO)
}

// One lock per plugin, held across SPS ports through child reaping and cleanup.
// The lock file lives outside the removable installation.
pub fn lease(id: &str, exclusive: bool) -> Result<File> {
    if !valid_id(id) {
        return Err(INVALID);
    }
    let file = files::lock_file(&root(true)?.join(format!(".{id}.lock"))).map_err(|_| IO)?;
    if exclusive {
        file.try_lock()
    } else {
        file.try_lock_shared()
    }
    .map_err(|_| BUSY)?;
    Ok(file)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Installed {
    id: String,
    version: String,
    enabled: bool,
    generation: String,
    digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    projects: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    manifest_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gui_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    worker_hash: Option<String>,
}
impl Installed {
    fn permits(&self, project: Option<&str>) -> bool {
        self.projects
            .as_ref()
            .is_none_or(|ids| project.is_some_and(|id| ids.iter().any(|p| p == id)))
    }
}
pub(crate) fn valid_project(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, x)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                x == b'-'
            } else {
                x.is_ascii_hexdigit()
            }
        })
}
#[derive(Deserialize, Default)]
pub struct Scope {
    generation: Option<String>,
    plugin: Option<String>,
    project: Option<String>,
    digest: Option<String>,
    #[serde(default)]
    disabled: bool,
}
fn installed(dir: &Path, id: &str) -> Option<Installed> {
    if !valid_id(id) || !dir.symlink_metadata().ok()?.is_dir() {
        return None;
    }
    let rec: Installed = serde_json::from_slice(&read_file(&dir.join(MARKER), 32 << 10)?).ok()?;
    (rec.id == id && version(&rec.version).is_some() && rec.generation.len() == 32).then_some(rec)
}
pub fn active(id: &str, generation: &str, project: Option<&str>) -> Result<(PathBuf, Manifest)> {
    if !valid_id(id) {
        return Err(INVALID);
    }
    let dir = root(false).map_err(|_| STALE)?.join(id);
    let rec = installed(&dir, id).ok_or(STALE)?;
    if !rec.enabled || rec.generation != generation {
        return Err(STALE);
    }
    if !rec.permits(project) {
        return Err(ApiError(StatusCode::FORBIDDEN, "当前项目没有启用此插件。"));
    }
    if let Some(expected) = rec.manifest_hash
        && digest(&read_file(&dir.join("sps.json"), 512 << 10).ok_or(MANIFEST)?) != expected
    {
        return Err(STALE);
    }
    let manifest = Manifest::load(&dir)?;
    if manifest.id != id || manifest.version != rec.version {
        return Err(STALE);
    }
    Ok((dir, manifest))
}
pub(crate) async fn verify_worker(dir: &Path, id: &str) -> Result<()> {
    if let Some(expected) = installed(dir, id).ok_or(STALE)?.worker_hash {
        let path = dir.join("run");
        let found = tokio::task::spawn_blocking(move || files::worker_identity(&path))
            .await
            .map_err(|_| IO)?;
        if found.as_ref() != Some(&expected) {
            return Err(STALE);
        }
    }
    Ok(())
}
pub async fn status() -> Json<Value> {
    let market = catalog();
    let mut rows = BTreeMap::new();
    for (id, p) in &market {
        let mut out = json!(p);
        out["available"] = json!(
            p.store()
                .and_then(|file| file.symlink_metadata().ok())
                .is_some_and(|m| m.is_file() && m.len() == p.size)
        );
        out["installed"] = json!(false);
        out["enabled"] = json!(false);
        rows.insert(id.clone(), out);
    }
    if let Ok(dir) = root(false)
        && let Ok(entries) = fs::read_dir(dir)
    {
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().into_owned();
            let Some(rec) = installed(&entry.path(), &id) else {
                continue;
            };
            let manifest = Manifest::load(&entry.path())
                .ok()
                .filter(|m| m.id == id && m.version == rec.version);
            let out=rows.entry(id.clone()).or_insert_with(||json!({"id":id,"name":id,"description":"从离线包安装","version":rec.version,"available":false}));
            out["installed"] = json!(true);
            out["installedVersion"] = json!(rec.version);
            out["enabled"] = json!(rec.enabled && manifest.is_some());
            out["generation"] = json!(rec.generation);
            out["projects"] = json!(rec.projects);
            out["digest"] = json!(rec.digest);
            out["artwork"] = json!(dispatch::artwork(&entry.path()).is_some());
            out["broken"] = json!(manifest.is_none());
            out["update"] = json!(
                market
                    .get(&id)
                    .is_some_and(|p| version(&p.version) > version(&rec.version))
            );
            if let Some(m) = manifest {
                out["name"] = json!(m.name);
                out["description"] = json!(m.description);
                out["author"] = json!(m.author);
                out["permissions"] = json!(m.permissions);
            }
        }
    }
    Json(json!({"plugins":rows.into_values().collect::<Vec<_>>(),"protocol":1}))
}
pub async fn describe(
    UrlPath((id, generation)): UrlPath<(String, String)>,
    Query(scope): Query<Scope>,
) -> Result<Json<Manifest>> {
    let _guard = lease(&id, false)?;
    Ok(Json(active(&id, &generation, scope.project.as_deref())?.1))
}
pub async fn gui(
    UrlPath((id, generation)): UrlPath<(String, String)>,
    Query(scope): Query<Scope>,
) -> Result<Html<String>> {
    let _guard = lease(&id, false)?;
    let (dir, _) = active(&id, &generation, scope.project.as_deref())?;
    let bytes = read_file(&dir.join("index.html"), MAX_GUI_BYTES).ok_or(MANIFEST)?;
    if let Some(expected) = installed(&dir, &id).ok_or(STALE)?.gui_hash
        && digest(&bytes) != expected
    {
        return Err(STALE);
    }
    Ok(Html(String::from_utf8(bytes).map_err(|_| MANIFEST)?))
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Install,
    Update,
    Enable,
    Disable,
    Uninstall,
    Include,
    Exclude,
    All,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mutation {
    id: String,
    action: Action,
    generation: Option<String>,
    sha256: Option<String>,
    project: Option<String>,
    #[serde(default)]
    disabled: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Download {
    id: String,
}
pub async fn download(Json(req): Json<Download>) -> Result<impl axum::response::IntoResponse> {
    let p = package(&req.id)?;
    let name = p.filename();
    let bytes = tokio::task::spawn_blocking(move || p.verified())
        .await
        .map_err(|_| IO)??;
    Ok((
        [
            (header::CONTENT_TYPE, "application/gzip".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
        ],
        bytes,
    ))
}
pub async fn manage(Json(change): Json<Mutation>) -> Result<Json<Value>> {
    tokio::task::spawn_blocking(move || change.apply())
        .await
        .map_err(|_| IO)??;
    Ok(status().await)
}
pub async fn import(Query(scope): Query<Scope>, bytes: Bytes) -> Result<Json<Value>> {
    tokio::task::spawn_blocking(move || {
        if scope
            .digest
            .as_ref()
            .is_some_and(|hash| *hash != digest(&bytes))
        {
            return Err(STALE);
        }
        let candidate = stage(&bytes, None)?;
        if scope.generation.is_some()
            && (scope.digest.is_none()
                || scope.project.is_some()
                || scope.disabled
                || scope.plugin.as_deref() != Some(candidate.manifest.id.as_str()))
        {
            return Err(STALE);
        }
        candidate.commit(scope.generation, scope.project, scope.disabled, || true)
    })
    .await
    .map_err(|_| IO)??;
    Ok(status().await)
}
impl Mutation {
    fn apply(self) -> Result<()> {
        let id = &self.id;
        if matches!(self.action, Action::Install | Action::Update) {
            let p = package(id)?;
            if self.sha256.as_deref() != Some(p.sha256.as_str())
                || matches!(self.action, Action::Update) != self.generation.is_some()
            {
                return Err(STALE);
            }
            return stage(&p.verified()?, Some(&p))?.commit(
                self.generation,
                self.project,
                self.disabled,
                || true,
            );
        }
        let _guard = lease(id, true)?;
        let base = root(false)?;
        let dir = base.join(id);
        let mut rec = installed(&dir, id).ok_or(UNMANAGED)?;
        if self.generation.as_deref() != Some(&rec.generation) {
            return Err(STALE);
        }
        let was_enabled = rec.enabled;
        if matches!(self.action, Action::Uninstall) {
            let trash = Scratch::new(&base, scratch::PACKAGE).map_err(|_| IO)?;
            fs::rename(&dir, trash.path().join("contents")).map_err(|_| IO)?;
            return trash.close().map_err(|_| IO);
        }
        if matches!(self.action, Action::Include | Action::Exclude) {
            let project = self.project.filter(|p| valid_project(p)).ok_or(INVALID)?;
            if matches!(self.action, Action::Include) {
                // A legacy allow-list can be extended without invalidating
                // existing editors. Never turn a global install into a list.
                let ids = rec.projects.as_mut().ok_or(INVALID)?;
                if !ids.contains(&project) {
                    if ids.len() >= 512 {
                        return Err(INVALID);
                    }
                    ids.push(project);
                }
                rec.enabled = true;
            } else {
                let ids = rec.projects.as_mut().ok_or(INVALID)?;
                ids.retain(|p| p != &project);
                if ids.is_empty() {
                    rec.enabled = false;
                }
            }
        } else if matches!(self.action, Action::All) {
            rec.projects = None;
            rec.enabled = true;
        } else {
            rec.enabled = matches!(self.action, Action::Enable);
        }
        if rec.enabled {
            let m = Manifest::load(&dir)?;
            if m.id != *id || m.version != rec.version {
                return Err(MANIFEST);
            }
        }
        if was_enabled != rec.enabled {
            rec.generation = token()?;
        }
        save_state(&dir, &rec)
    }
}
struct Stage {
    temp: Scratch,
    manifest: Manifest,
    digest: String,
    gui_hash: String,
    worker_hash: Option<String>,
}
fn stage(bytes: &[u8], pkg: Option<&Package>) -> Result<Stage> {
    let base = root(true)?;
    let temp = Scratch::new(&base, scratch::PACKAGE).map_err(|_| IO)?;
    let child = temp.path().join("contents");
    files::private_dir(&child).map_err(|_| IO)?;
    extract(bytes, &child)?;
    let m = Manifest::load(&child)?;
    let gui = read_file(&child.join("index.html"), MAX_GUI_BYTES).ok_or(MANIFEST)?;
    if gui.iter().all(u8::is_ascii_whitespace) {
        return Err(MANIFEST);
    }
    if std::str::from_utf8(&gui).is_err()
        || pkg.is_some_and(|p| p.id != m.id || p.version != m.version)
    {
        return Err(PACKAGE);
    }
    let worker_hash = if m.permits("compute") {
        Some(files::worker_identity(&child.join("run")).ok_or(MANIFEST)?)
    } else {
        None
    };
    Ok(Stage {
        worker_hash,
        temp,
        manifest: m,
        digest: digest(bytes),
        gui_hash: digest(&gui),
    })
}
impl Stage {
    fn commit(
        self,
        update: Option<String>,
        project: Option<String>,
        disabled: bool,
        active: impl Fn() -> bool,
    ) -> Result<()> {
        if project.as_ref().is_some_and(|p| !valid_project(p)) {
            return Err(INVALID);
        }
        let m = self.manifest;
        let child = self.temp.path().join("contents");
        let base = root(false)?;
        let mut projects = project.map(|p| vec![p]);
        let _guard = lease(&m.id, true)?;
        let dir = base.join(&m.id);
        let mut enabled = !disabled;
        if dir.symlink_metadata().is_ok() {
            let rec = installed(&dir, &m.id).ok_or(UNMANAGED)?;
            if update.is_none() {
                return Err(ApiError(
                    StatusCode::CONFLICT,
                    "该插件已安装，请通过市场更新，或先卸载旧版本。",
                ));
            }
            if update.as_deref() != Some(&rec.generation)
                || version(&m.version) <= version(&rec.version)
            {
                return Err(STALE);
            }
            enabled = rec.enabled;
            projects = rec.projects;
        } else if update.is_some() {
            return Err(STALE);
        }
        save_state(
            &child,
            &Installed {
                id: m.id,
                version: m.version,
                enabled,
                generation: token()?,
                digest: self.digest,
                projects,
                gui_hash: Some(self.gui_hash),
                worker_hash: self.worker_hash,
                manifest_hash: Some(digest(
                    &read_file(&child.join("sps.json"), 512 << 10).ok_or(MANIFEST)?,
                )),
            },
        )?;
        if !active() {
            return Err(STALE);
        }
        files::exchange(&child, &dir, update.is_some()).map_err(|_| IO)
    }
}
fn save_state(dir: &Path, rec: &Installed) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| IO)?;
    file.write_all(&serde_json::to_vec(rec).map_err(|_| IO)?)
        .map_err(|_| IO)?;
    file.persist(dir.join(MARKER)).map_err(|_| IO)?;
    Ok(())
}

// Tar member names must stay unambiguous on case-insensitive volumes too.
fn portable_path(name: &str) -> bool {
    name.trim_end_matches('/').split(['/', '\\']).all(|part| {
        let key = part.split('.').next().unwrap_or("").to_ascii_lowercase();
        !part.is_empty()
            && !part.ends_with(['.', ' '])
            && !part
                .chars()
                .any(|c| c.is_control() || "<>:\"|?*".contains(c))
            && !matches!(
                key.as_str(),
                "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
            )
            && !(key.len() == 4
                && (key.starts_with("com") || key.starts_with("lpt"))
                && key.as_bytes()[3].is_ascii_digit())
            && !part.eq_ignore_ascii_case(MARKER)
    })
}
fn extract(bytes: &[u8], dir: &Path) -> Result<()> {
    let mut archive = tar::Archive::new(GzDecoder::new(bytes));
    let mut remaining = 1u64 << 30;
    for (i, entry) in archive.entries().map_err(|_| PACKAGE)?.enumerate() {
        let mut file = entry.map_err(|_| PACKAGE)?;
        let name = file.path().map_err(|_| PACKAGE)?;
        if i >= 100_000
            || name.as_os_str().is_empty()
            || name.starts_with(MARKER)
            || name.to_str().is_none_or(|n| !portable_path(n))
            || !name.components().all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(PACKAGE);
        }
        let path = dir.join(&name);
        let kind = file.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&path).map_err(|_| IO)?;
            continue;
        }
        if !kind.is_file() {
            return Err(PACKAGE);
        }
        let size = file.size();
        // Reject oversized pages before expanding them into the staging directory.
        if name == Path::new("index.html") && size > MAX_GUI_BYTES {
            return Err(GUI_TOO_LARGE);
        }
        remaining = remaining.checked_sub(size).ok_or(PACKAGE)?;
        fs::create_dir_all(path.parent().ok_or(PACKAGE)?).map_err(|_| IO)?;
        // Executability is encoded by the portable tar manifest.
        let executable = file.header().mode().map_err(|_| PACKAGE)? & 0o111 != 0;
        if name == Path::new("run") && !executable {
            return Err(PACKAGE);
        }
        let mut sink = files::create_private(&path, executable).map_err(|_| IO)?;
        if io::copy(&mut file, &mut sink).map_err(|_| IO)? != size {
            return Err(PACKAGE);
        }
    }
    // tar stops at the first end marker. Consume the remaining padding so
    // the gzip decoder verifies its CRC and length, including for offline
    // imports. Reject appended or concatenated streams.
    let mut stream = archive.into_inner();
    let mut trailer = Vec::new();
    (&mut stream)
        .take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut trailer)
        .map_err(|_| PACKAGE)?;
    if trailer.len() > 4 * 1024 * 1024
        || trailer.iter().any(|b| *b != 0)
        || !stream.into_inner().is_empty()
        || !files::executable(&dir.join("run"))
    {
        return Err(PACKAGE);
    }
    Ok(())
}

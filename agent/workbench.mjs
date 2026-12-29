// Local user output choices. No API accepts an absolute output path from a
// plugin or model. A destination can be consumed by one matching write only.
import { randomUUID } from 'node:crypto'
import { files, locations } from './platform/index.mjs'
import { PublicError } from './providers.mjs'
import { browserParts, openInput, fileVersion } from './artifacts.mjs'
import { digest, uuid } from './research/records.mjs'

export const workbenchSchema = `
CREATE TABLE IF NOT EXISTS output_choices (
 token TEXT PRIMARY KEY, target TEXT NOT NULL, request TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS workbench_visits (
 project TEXT PRIMARY KEY REFERENCES projects(id), opened INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_documents (
 id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), plugin TEXT NOT NULL,
 path TEXT NOT NULL, version TEXT NOT NULL, generation TEXT, updated INTEGER NOT NULL, UNIQUE(project, path)
);
`
function deny(msg = '写出位置已失效，请重新选择。') {
  throw new PublicError(msg)
}
function signature({
  scope,
  plugin,
  generation,
  document,
  instance,
  operation,
  job,
  output,
  expected,
}) {
  if (
    scope?.kind !== 'standalone' ||
    ![scope.id, document, instance, job].every(uuid) ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(plugin) ||
    !/^[a-f0-9]{32}$/.test(generation) ||
    typeof operation !== 'string' ||
    !output
  )
    deny()
  return digest([
    scope.id,
    plugin,
    generation,
    document,
    instance,
    operation,
    job,
    output,
    expected,
  ])
}
export function chooseOutput(db, request, project) {
  const stamp = signature(request)
  const { folder, output } = request
  if (!!project === !!folder) deny()
  let target
  if (project)
    target = {
      work: project.path,
      workIdentity: locations.checkIdentity(project, locations.drives()),
      projectId: project.id,
    }
  else {
    const { path, identity } = locations.resolveProject(folder, locations.drives())
    if (!locations.writableDirectory(path)) deny('请选择可写的目录。')
    target = { work: path, workIdentity: identity }
  }
  if (!browserParts(output, []).length) deny()
  db.prepare('DELETE FROM output_choices WHERE expires <= ?').run(Date.now())
  const token = randomUUID()
  db.prepare('INSERT INTO output_choices VALUES(?,?,?,?)').run(
    token,
    JSON.stringify(target),
    stamp,
    Date.now() + 120000,
  )
  return { token }
}
export function consumeOutput(db, request) {
  if (!uuid(request.destination) || request.projectId) deny()
  const row = db
    .prepare('DELETE FROM output_choices WHERE token=? RETURNING *')
    .get(request.destination)
  if (!row || row.expires <= Date.now() || row.request !== signature(request)) deny()
  return JSON.parse(row.target)
}

export function recordDocument(db, workspace, project, plugin, path, generation) {
  const file = openInput(workspace.fd, path, workspace.masks)
  try {
    const reference =
      db
        .prepare(
          'SELECT id FROM saved_documents WHERE project=? AND plugin=? AND path=? AND generation IS ?',
        )
        .get(project, plugin, path, generation ?? null)?.id ?? randomUUID()
    const version = fileVersion(file.current)
    db.prepare(
      `INSERT INTO saved_documents VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(project,path) DO UPDATE SET id=excluded.id,plugin=excluded.plugin,
      generation=excluded.generation,version=excluded.version,updated=excluded.updated`,
    ).run(reference, project, plugin, path, version, generation ?? null, Date.now())
    return reference
  } finally {
    files.release(file.fd)
  }
}

const filename = '.sps-workbench.json'
function only(value, keys) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => keys.includes(k))
  )
}
function validate(layout) {
  if (
    !only(layout, ['selected', 'expanded', 'width', 'tabs']) ||
    !Array.isArray(layout.tabs) ||
    layout.tabs.length > 64 ||
    typeof layout.expanded !== 'boolean' ||
    !Number.isInteger(layout.width) ||
    layout.width < 0 ||
    layout.width > 12000
  )
    deny('工作台布局无效。')
  const seen = new Set()
  for (const t of layout.tabs) {
    if (
      !only(t, ['plugin', 'reference', 'view']) ||
      typeof t.plugin !== 'string' ||
      !/^[a-z][a-z0-9_-]{0,63}$/.test(t.plugin) ||
      seen.has(t.plugin) ||
      (t.reference !== undefined && !uuid(t.reference))
    )
      deny('工作台工程引用无效。')
    seen.add(t.plugin)
    if (t.view !== undefined) {
      const v = t.view
      if (
        !t.reference ||
        !only(v, ['zoom', 'x', 'y', 'selection']) ||
        ![v.zoom, v.x, v.y].every((n) => Number.isFinite(n) && Math.abs(n) <= 10000000) ||
        v.zoom <= 0 ||
        !Array.isArray(v.selection) ||
        v.selection.length > 64 ||
        !v.selection.every(uuid)
      )
        deny('视图中含有不支持的内容。')
    }
  }
  if (!seen.has(layout.selected) && (seen.size || layout.selected !== '')) deny('工作台选项无效。')
  return layout
}
function readLayout(workspace, projectId) {
  let file
  try {
    file = files.openFile(workspace.fd, [filename])
    if (file.current.size > 65536n) deny()
    const bytes = Buffer.alloc(Number(file.current.size))
    if (files.readAt(file.fd, bytes, 0, bytes.length, 0) !== bytes.length) deny()
    const data = JSON.parse(bytes.toString('utf8'))
    if (
      !only(data, ['format', 'projectId', 'layout']) ||
      data.projectId !== projectId ||
      data.format !== 'sps-workbench/1'
    )
      deny()
    return { layout: validate(data.layout), etag: fileVersion(file.current) }
  } catch (error) {
    if (error.code === 'ENOENT') return { layout: null, etag: null }
    deny('不能验证工作台状态文件，已保留原文件。')
  } finally {
    if (file) files.release(file.fd)
  }
}
export function workbenchState(db, workspace, check, { projectId, etag, layout, visit }) {
  check()
  const old = readLayout(workspace, projectId)
  if (visit === true)
    db.prepare('INSERT OR REPLACE INTO workbench_visits VALUES(?,?)').run(projectId, Date.now())
  if (layout !== undefined) {
    validate(layout)
    for (const { plugin, reference } of layout.tabs) {
      if (
        reference &&
        !db
          .prepare('SELECT 1 FROM saved_documents WHERE id=? AND plugin=? AND project=?')
          .get(reference, plugin, projectId)
      )
        deny('此工程不属于当前工作台。')
    }
    if ((etag ?? null) !== old.etag) deny('其他窗口已更改布局，原文件已保护。请核对变化。')
    const data = Buffer.from(JSON.stringify({ format: 'sps-workbench/1', projectId, layout }))
    if (data.length > 65536) deny('工作台状态过大，请减少打开的工程。')
    const saved = files.commit(workspace, [filename], data, old.etag, check, 0o600)
    if (!saved.saved) deny('保存期间其他窗口修改了布局，请核对变化。')
  }
  const docs = db
    .prepare(
      'SELECT id AS reference,plugin,path,generation,updated FROM saved_documents WHERE project=? ORDER BY updated DESC',
    )
    .all(projectId)
  return { ...(layout === undefined ? old : readLayout(workspace, projectId)), documents: docs }
}

export async function readDocument(workspace, check, record) {
  if (!record) deny('保存的工程引用已失效。')
  const file = openInput(workspace.fd, record.path, workspace.masks)
  try {
    if (fileVersion(file.current) !== record.version || file.current.size > 134217728n)
      deny('文件已变更或超过大小限制，请手动打开。')
    const { bytes } = await files.snapshot(file, new AbortController().signal)
    check()
    const current = openInput(workspace.fd, record.path, workspace.masks)
    try {
      files.verifyFile(workspace, record.path, current, file.current)
    } finally {
      files.release(current.fd)
    }
    return bytes
  } finally {
    files.release(file.fd)
  }
}

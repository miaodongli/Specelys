// This library stores local projects and conversations. A project uses its
// selected folder locally. Only a filtered working copy is visible to Core.
import {
  schema,
  audienceFor,
  enabled,
  sessionState,
  invalidate,
  digest,
} from './research/records.mjs'
import { expiration, overview } from './research/view.mjs'
import { manage } from './research/manage.mjs'
import { migrate } from './research/migration.mjs'
import { targetFor } from './research/author.mjs'
import { space } from './research/space.mjs'
import { operate } from './research/tool.mjs'
import { observe, fingerprint } from './research/evidence.mjs'
import { checkText } from './contract.mjs'
import { Workspace, writeOutput } from './artifacts.mjs'
import { locations, files } from './platform/index.mjs'
import { permissionSchema, permissionSettings, storeFor } from './permissions/store.mjs'
import {
  openWindow,
  startRun,
  appendWindow,
  forkWindow,
  selectModel,
  safePair,
  windowSchema,
} from './window.mjs'
export { safePair } from './window.mjs'
import { DatabaseSync } from 'node:sqlite'
import { publicTask } from './task.mjs'
import { runInfo } from './window-budget.mjs'
import { tokenWindow } from './capacity.mjs'
import {
  workbenchSchema,
  chooseOutput,
  consumeOutput,
  recordDocument,
  workbenchState,
  readDocument,
} from './workbench.mjs'
import { randomUUID } from 'node:crypto'
import { PublicError, isProvider, validModelId } from './providers.mjs'
import { preparationError } from './errors.mjs'

const bad = (message = '本机项目或会话信息无效。') => {
  throw new PublicError(message)
}
const validId = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
const validModel = (m) => m === '' || validModelId(m)
const { folders, createFolder, drives, project, verifyWorkFd, protectedProjectPaths } = locations
export { verifyWorkFd, protectedProjectPaths }
function database() {
  const db = new DatabaseSync(locations.privateDatabase())
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
    migrate(db, ddl + ';' + schema + ';' + permissionSchema + ';' + windowSchema + workbenchSchema)
    return db
  } catch (e) {
    db.close()
    throw e
  }
}
function use(fn, write = false) {
  const db = database()
  try {
    if (write) db.exec('BEGIN IMMEDIATE')
    const value = fn(db)
    if (write) db.exec('COMMIT')
    return value
  } finally {
    db.close()
  }
}
const ddl = [
  'CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,path TEXT UNIQUE NOT NULL,work TEXT NOT NULL,identity TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,messages TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS local_only_files(identity TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS preferences(id INTEGER PRIMARY KEY,payload TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS contexts(chat TEXT PRIMARY KEY REFERENCES chats(id),scope TEXT NOT NULL,pairs TEXT NOT NULL)',
].join(';\n')

function getProject(db, id) {
  if (!validId(id)) bad()
  const row = db.prepare('SELECT * FROM projects WHERE id=?').get(id)
  if (!row) bad('未找到该项目。')
  return row
}

function checkedWork(db, row, disks = drives()) {
  const workIdentity = locations.checkIdentity(row, disks)
  if (row.work !== row.path) {
    // Called inside the same transaction as project lookup. Files, project
    // IDs, chat IDs and committed contexts are left in their original places.
    db.prepare('UPDATE projects SET work=path,identity=? WHERE id=?').run(workIdentity, row.id)
  }
  return { work: row.path, workIdentity }
}
function addProject(db, input) {
  const disks = drives()

  const { path, identity, matches } = locations.resolveProject(input, disks)
  let found = db.prepare('SELECT * FROM projects WHERE path=?').get(path)
  if (!found && matches) found = db.prepare('SELECT * FROM projects').all().find(matches)
  if (found) {
    checkedWork(db, found, disks)
    return project(found, disks)
  }
  if (!locations.writableDirectory(path)) bad('请选择有写入权限的项目目录。')
  const id = randomUUID()
  db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(id, path, path, identity)
  return project({ id, path }, disks)
}

function preference(db, { projectId, provider, model, tuning }) {
  if (projectId !== '') getProject(db, projectId)
  if (provider !== undefined && !isProvider(provider)) bad()
  if (model !== undefined && !validModel(model)) bad()
  const result = { projectId, provider, model }
  if (tuning !== undefined) {
    if (!Array.isArray(tuning) || tuning.length > 128) bad()
    result.tuning = tuning.map((item) => {
      if (
        !item ||
        !isProvider(item.provider) ||
        !validModel(item.model) ||
        !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(item.effort)
      )
        bad()
      return { provider: item.provider, model: item.model, effort: item.effort }
    })
  }
  return result
}
function cleanMessage(m) {
  if (
    !m ||
    !['you', 'agent', 'error', 'tool', 'summary', 'boundary'].includes(m.role) ||
    typeof m.text !== 'string'
  )
    bad()
  // Display history stays local. Model history is built separately from actual
  // submitted requests and completed responses, never from browser-supplied text.
  const text = m.text.replace(/\bsk-[a-zA-Z0-9_-]{12,}/g, '[密钥已隐藏]')
  const service = typeof m.service === 'string' ? m.service.slice(0, 180) : undefined
  const activity =
    m.role === 'tool' && ['research', 'research-warning'].includes(m.activity)
      ? m.activity
      : undefined
  return {
    role: m.role,
    text,
    service,
    ...(m.role === 'you' && validId(m.attempt) ? { attempt: m.attempt } : {}),
    ...(activity ? { activity } : {}),
  }
}
// Local, deterministic titles. A rename is independent of message appends;
// appending to an older tab cannot undo a concurrent rename.
function suggestTitle(messages) {
  const text = (messages.find((m) => m.role === 'you')?.text || '')
    .trim()
    .replace(/^[\s#>*-]+/, '')
    .replace(/[\r\n]+/g, '。')
  const first =
    text
      .split(/[。！？!?；;]/u, 1)[0]
      .replace(/\s+/g, ' ')
      .trim() || '新对话'
  const chars = Array.from(first)
  if (chars.length <= 36) return first
  const short = chars.slice(0, 34).join('')
  const last = Math.max(short.lastIndexOf('，'), short.lastIndexOf(', '), short.lastIndexOf(' '))
  return (last >= 12 ? short.slice(0, last) : short).trimEnd() + '…'
}
function renameChat(db, { id, title, expected }) {
  const row = readChat(db, id)
  if (expected !== row.title) bad('标题已在其他页面更改，请刷新后重试。')
  if (
    title !== null &&
    (typeof title !== 'string' ||
      !title.trim() ||
      Array.from(title.trim()).length > 100 ||
      /[\x00-\x1f\x7f]/.test(title))
  )
    bad('标题应为 1 到 100 个字符。')
  const next = title === null ? suggestTitle(row.messages) : title.trim()
  db.prepare('UPDATE chats SET title=? WHERE id=?').run(next, id)
  return { id, title: next }
}

// Fork from persisted records, never from a browser-provided history. Transfer
// only matching, already-confirmed model turns before the selected request.
// The credential scope is checked again by prepareContext on the next turn.
function forkChat(db, { id, index, length, provider, model }) {
  const row = readChat(db, id)
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    row.messages[index]?.role !== 'you' ||
    row.messages.length !== length ||
    !isProvider(provider) ||
    !validModel(model)
  )
    bad('这段对话有更新，请重新打开后再试。')
  const prefix = row.messages.slice(0, index)
  const fork = {
    id: randomUUID(),
    projectId: row.projectId,
    provider,
    model,
    messages: prefix,
    updated: Date.now(),
  }
  if (!prefix.length) return fork
  const title = '分支 · ' + suggestTitle(prefix)
  db.prepare('INSERT INTO chats VALUES(?,?,?,?,?,?,?)').run(
    fork.id,
    row.projectId,
    provider,
    model,
    title,
    fork.updated,
    JSON.stringify(prefix),
  )
  forkWindow(db, row, fork, index)
  return { ...fork, title }
}
function saveChat(db, chat) {
  if (
    !chat ||
    !validId(chat.id) ||
    !isProvider(chat.provider) ||
    !validModel(chat.model) ||
    !Array.isArray(chat.messages) ||
    !chat.messages.length ||
    !Number.isSafeInteger(chat.updated)
  )
    bad()
  const { id, projectId, provider, model } = chat
  preference(db, chat)
  const messages = chat.messages.map(cleanMessage)
  let reset = false
  const old = db
    .prepare('SELECT projectId,provider,model,messages,updated,title FROM chats WHERE id=?')
    .get(id)
  if (old) {
    if (old.projectId !== projectId) bad('无法将同一会话写入其他项目。')
    const existing = JSON.parse(old.messages)
    if (
      existing.length > messages.length ||
      existing.some(
        (m, i) =>
          m.role !== messages[i].role ||
          m.text !== messages[i].text ||
          m.attempt !== messages[i].attempt,
      )
    )
      bad('这条会话已有其他修改，已保护原记录。请从侧栏重新打开。')
    if (
      old.provider !== provider ||
      old.model !== model ||
      messages.slice(existing.length).some((m) => m.role === 'boundary')
    ) {
      selectModel(
        db,
        chat,
        old,
        messages.slice(existing.length).some((m) => m.role === 'boundary') &&
          (old.provider !== provider || old.model !== model),
      )
      invalidate(db, [id])
      reset = true
    }
  }
  const updated = Date.now()
  const title = (old?.messages !== '[]' && old?.title) || suggestTitle(messages)
  db.prepare(
    'INSERT INTO chats VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,model=excluded.model,title=excluded.title,updated=excluded.updated,messages=excluded.messages',
  ).run(id, projectId, provider, model, title, updated, JSON.stringify(messages))
  return { id, projectId, provider, model, title, updated, ...(reset ? { retire: [id] } : {}) }
}
function readChat(db, id) {
  if (!validId(id)) bad()
  const row = db.prepare('SELECT * FROM chats WHERE id=?').get(id)
  if (!row) bad('没有找到这条会话。')
  return { ...row, messages: JSON.parse(row.messages) }
}
// A completed public answer can win the race against the renderer saving the
// final bubble. Reconcile from a matching host commit, never run the prompt.
function restoredChat(db, id) {
  const chat = readChat(db, id)
  const i = chat.messages.findLastIndex((m) => m.role === 'you' && m.attempt)
  if (
    i < 0 ||
    chat.messages.slice(i + 1).some((m) => ['agent', 'boundary', 'error'].includes(m.role))
  )
    return chat
  const row = db
    .prepare(
      `SELECT t.pair FROM window_runs r JOIN window_turns t
    ON r.chat=t.chat AND r.stream=t.stream AND r.revision=t.seq
    WHERE r.request=? AND r.chat=? AND r.anchor=? AND r.state='complete' AND t.audience IS NULL`,
    )
    .get(chat.messages[i].attempt, id, i)
  if (row) {
    const pair = JSON.parse(row.pair)
    const n = chat.messages.findLastIndex((m) => m.role === 'you')
    if (
      pair.anchor === n &&
      safePair(pair) &&
      pair.prompts.at(-1) === chat.messages[n].text.trim()
    ) {
      chat.messages.push({ role: 'agent', text: pair.answer })
      db.prepare('UPDATE chats SET messages=? WHERE id=?').run(JSON.stringify(chat.messages), id)
    }
  }
  return chat
}
// The model has no access to the browser's local file operations. The project
// ID resolves through the same pinned root and exclusions as a normal turn.
function browserWorkspace(projectId) {
  const { work, workIdentity } = use((db) => checkedWork(db, getProject(db, projectId)), true)
  const workspace = new Workspace(work)
  const check = () => verifyWorkFd(work, workIdentity, workspace.fd)
  try {
    check()
    workspace.protect(protectedProjectPaths(work))
    return { workspace, check }
  } catch (e) {
    workspace.close()
    throw e
  }
}
function fileError(e) {
  if (e instanceof PublicError) throw e
  if (e.message === 'preview_size') bad('文件超过 16 MB，请下载后打开。')
  if (e.message === 'file_size') bad('文件超过 100 MB，请从本机项目目录打开。')
  if (e.message === 'file_changed') bad('读取期间文件有变动，请刷新后重试。')
  if (e.code === 'ENOENT' || e.message === 'missing_files')
    bad('找不到该项目文件，可能已移动或删除。')
  bad('无法访问该项目文件。请检查权限和路径，隐藏文件、链接和项目外路径不可用。')
}
function listFiles(data) {
  const { workspace, check } = browserWorkspace(data.projectId)
  try {
    const result = workspace.listFiles(data)
    check()
    return result
  } catch (e) {
    fileError(e)
  } finally {
    workspace.close()
  }
}
export async function projectFile({
  projectId,
  path,
  preview = false,
  reference,
  plugin,
  generation,
}) {
  const { workspace, check } = browserWorkspace(projectId)
  try {
    if (reference !== undefined) {
      if (!validId(reference) || preview || path !== undefined) bad()
      const doc = use((db) =>
        db
          .prepare(
            'SELECT * FROM saved_documents WHERE id=? AND plugin=? AND project=? AND generation IS ?',
          )
          .get(reference, plugin, projectId, generation ?? null),
      )
      return await readDocument(workspace, check, doc)
    }
    const bytes = await workspace.readFile(path, preview)
    check()
    return bytes
  } catch (e) {
    fileError(e)
  } finally {
    workspace.close()
  }
}

export function library(data, identity, declaredWindow) {
  if (data.action === 'workbench') {
    const { workspace, check } = browserWorkspace(data.projectId)
    try {
      return use(
        (db) => workbenchState(db, workspace, check, data),
        !!data.layout || data.visit === true,
      )
    } finally {
      workspace.close()
    }
  }
  if (data.action === 'outputTarget')
    return use(
      (db) =>
        chooseOutput(
          db,
          data,
          data.destinationProject ? getProject(db, data.destinationProject) : null,
        ),
      true,
    )
  if (data.action === 'listFiles') return listFiles(data)
  if (data.action === 'folders') return folders(data.path)
  if (data.action === 'createFolder') return createFolder(data.path, data.name)
  return use((db) => {
    switch (data.action) {
      case 'space':
        return space(db, data, identity)
      case 'permissions':
        return permissionSettings(db, data)
      case 'index': {
        const disks = drives()
        return {
          projects: db
            .prepare(
              `SELECT p.* FROM projects p LEFT JOIN workbench_visits v ON v.project=p.id
              LEFT JOIN (SELECT projectId,max(updated) AS recent FROM chats GROUP BY projectId) c ON c.projectId=p.id
              ORDER BY max(coalesce(v.opened,0),coalesce(c.recent,0)) DESC,p.rowid DESC`,
            )
            .all()
            .map((row) => project(row, disks)),
          chats: db
            .prepare(
              "SELECT id, projectId, provider, model, title, updated FROM chats WHERE messages <> '[]' OR id IN (SELECT chat FROM research_sessions WHERE study IS NOT NULL UNION SELECT chat FROM research_notes) ORDER BY updated DESC",
            )
            .all(),
          preference:
            JSON.parse(
              db.prepare('SELECT payload FROM preferences WHERE id=1').get()?.payload || 'null',
            ) ?? undefined,
        }
      }
      case 'research': {
        if (!validId(data.conversationId) || !isProvider(data.provider) || !validModel(data.model))
          bad()
        const id = data.conversationId
        if (data.projectId !== '') getProject(db, data.projectId)
        let chat
        if (db.prepare('SELECT 1 FROM chats WHERE id=?').get(id)) chat = readChat(db, id)
        else {
          chat = { id, projectId: data.projectId, messages: [] }
          if (data.op !== 'view') bad('本对话还没有消息。请直接在研究记录空间创建课题或笔记。')
        }
        if (chat.projectId !== data.projectId) bad()
        return manage(db, chat, data, identity)
      }
      case 'renameChat':
        return renameChat(db, data)
      case 'forkChat':
        return forkChat(db, data)
      case 'windowStatus':
        return windowStatus(db, data, identity, declaredWindow)
      case 'readChat':
        return restoredChat(db, data.id)
      case 'saveChat':
        return saveChat(db, data.chat)
      case 'addProject':
        return addProject(db, data.path)
      case 'preference':
        db.prepare('INSERT OR REPLACE INTO preferences VALUES(1,?)').run(
          JSON.stringify(preference(db, data.preference)),
        )
        return {}
      default:
        bad()
    }
  }, ['addProject', 'readChat', 'saveChat', 'preference', 'renameChat', 'forkChat', 'research', 'space', 'permissions'].includes(data.action))
}

// Only host-verified turns can accompany the current user's request.
export function prepareContext(
  { projectId = '', conversationId = '', provider, model = '', state, studyTarget },
  identity,
  declaredWindow,
) {
  if (!projectId && !conversationId) return {}
  return use((db) => {
    const chat = conversationId ? readChat(db, conversationId) : undefined
    if (
      chat &&
      (chat.projectId !== projectId || chat.provider !== provider || chat.model !== (model || ''))
    )
      bad('当前会话与项目或模型不匹配，请重新打开会话。')
    let folder = { work: undefined }
    if (projectId) {
      try {
        folder = checkedWork(db, getProject(db, projectId))
      } catch (error) {
        throw preparationError(error)
      }
      folder.localOutputs = withLocalOutputs
      folder.projectId = projectId
    }
    if (!conversationId || !identity) return folder
    const research = {
      ...sessionState(db, conversationId),
      projectId,
      audience: audienceFor(chat, identity),
    }
    research.expiry = expiration(db, research)
    research.target = targetFor(db, research, studyTarget)
    const capacity = tokenWindow(provider, model, declaredWindow)
    const window = openWindow(db, chat, identity, research, fingerprint(state), capacity, state)
    const { last, hint } = runInfo(db, window, true)
    if (hint?.task) window.task = hint.task
    return {
      ...folder,
      capacity,
      runtimeScope: JSON.stringify([
        projectId,
        conversationId,
        research.audience,
        research.epoch,
        enabled(research),
      ]),
      window,
      conversationId,
      pairs: window.pairs,
      research,
      layers: {
        ...overview(db, research, state),
        ...(research.target ? { editing: { study: true, page: !!research.target.page } } : {}),
        ...(window.task ? { task: publicTask(window.task, state) } : {}),
        ...(last && last.state !== 'complete'
          ? {
              interruption: {
                state: 'verify',
                ...(hint?.request ? { request: hint.request } : {}),
                completed: last.completed,
                failed: last.failed,
                unconfirmed: last.pending > 0,
              },
            }
          : {}),
      },
    }
  }, !!projectId)
}
// Revalidate at use time. A suspended renderer or concurrent library change
// must not be able to populate a new authorization generation with old data.
function current(db, s) {
  return s.epoch === sessionState(db, s.chat).epoch && (!s.expiry || s.expiry > Date.now())
}
export const permissionStore = storeFor(use, current)
export function activeContext(ctx) {
  try {
    return !ctx?.research || use((db) => current(db, ctx.research))
  } catch {
    return false
  }
}
export function researchCall(ctx, active, args) {
  const s = ctx?.research
  if (!s) return { ok: false, code: 'not_available' }
  try {
    const { output, epoch } = use((db) => {
      if (!current(db, s)) bad()
      const now = sessionState(db, s.chat)
      if (s.study !== now.study)
        return { output: { ok: false, code: 'study_changed' }, epoch: now.epoch }
      const output = operate(db, s, active, args)
      return { output, epoch: sessionState(db, s.chat).epoch }
    }, true)
    s.epoch = epoch
    return output
  } catch {
    return {
      ok: false,
      code: 'research_denied',
      hint: '核对当前记录、版本和权限。临时或借阅材料不可写入，研究者原话须为本轮连续原文。',
    }
  }
}
export function researchEvidence(ctx, state, plugin, output) {
  const s = ctx?.research
  if (!s || !enabled(s)) return []
  return use((db) => (current(db, s) ? observe(db, s, state, plugin, output) : []), true)
}
// Record counters and an intent marker, never a serialized operation or private tool result.
// Only short, validated goals and host task state can help a later process
// inspect an interrupted turn. No renderer history, tool input, or model stream.
function pendingHint(run) {
  if (!run?.task || run.exposed || run.revised || run.legacy || run.sources?.size || run.wroteNote)
    return null
  const request = run.task.latestRequest || run.task.initialRequest
  return JSON.stringify({ task: run.task, request })
}
export function beginRun(ctx, attempt, fresh, run) {
  if (!ctx?.window) return
  const w = ctx.window
  use((db) => {
    const chat = readChat(db, w.chat)
    if (!current(db, ctx.research) || chat.model !== w.model || chat.provider !== w.provider)
      bad('本轮连接或授权已改变，请重新打开会话。')
    let anchor = null
    if (attempt != null) {
      if (!validId(attempt)) bad()
      anchor = chat.messages.findLastIndex((m) => m.role === 'you')
      if (
        anchor < 0 ||
        chat.messages[anchor].attempt !== attempt ||
        (run &&
          digest(chat.messages[anchor].text.trim()) !==
            (ctx.requestDigest ?? digest(run.prompts.at(-1))))
      )
        bad('消息已变更，请核对最新会话。')
    }
    startRun(db, w, attempt ?? randomUUID(), anchor, fresh, pendingHint(run))
  }, true)
}

function updateRun(db, w, run, state) {
  const stamp = Date.now()
  const progress = run.turnProgress || {}
  const report = run.usage
  const usage = report
    ? JSON.stringify({
        used: report.used,
        capacity: report.capacity,
        estimated: report.estimated,
        phase: report.phase,
        ...(run.billing?.reports ? { billing: run.billing } : {}),
      })
    : null
  const changed = db
    .prepare(
      `UPDATE window_runs SET state=?,completed=?,failed=?,pending=?,usage=coalesce(?,usage),
     compacted=coalesce(?,compacted),updated=?,revision=?,hint=?
     WHERE request=? AND chat=? AND stream=? AND state='working'`,
    )
    .run(
      state,
      progress.completed || 0,
      progress.failed || 0,
      run.unconfirmed || 0,
      usage,
      run.compactedAt ?? null,
      stamp,
      state === 'complete' && w.revision === w.baseRevision ? null : w.revision,
      state === 'complete' ? null : pendingHint(run),
      w.request,
      w.chat,
      w.stream,
    )
  if (!changed.changes) bad('操作记录已失效，先核对工作台。')
}

export function checkpoint(ctx, run, state = 'working') {
  if (!ctx?.window?.request) return
  use((db) => updateRun(db, ctx.window, run, state), true)
}

function windowStatus(db, data, identity, declaredWindow) {
  const chat = readChat(db, data.id)
  if (!identity || chat.provider !== data.provider || chat.model !== data.model) return {}
  const research = {
    ...sessionState(db, chat.id),
    audience: audienceFor(chat, identity),
    projectId: chat.projectId,
  }
  const window = openWindow(
    db,
    chat,
    identity,
    research,
    fingerprint(data.state),
    tokenWindow(chat.provider, chat.model, declaredWindow),
    data.state,
  )
  if (!window.stream) return {}
  return { ...window.usage, ...runInfo(db, window) }
}

export function remember(
  ctx,
  prompts,
  answer,
  portable = !Object.values(ctx?.layers || {}).some(
    (rows) => Array.isArray(rows) && rows.some((r) => r.kind !== 'plugin'),
  ),
  { skip = false, meter, tools = 0, task, run, basis, publicPart, state } = {},
) {
  if (!ctx?.window || !prompts.length || !answer) return
  const w = ctx.window
  const pair = {
    prompts,
    answer,
    ...(portable ? {} : { portable: false }),
    ...(basis ? { basis } : {}),
    ...(publicPart ? { publicPart } : {}),
  }
  skip ||= !safePair(pair)
  use((db) => {
    const chat = readChat(db, ctx.conversationId)
    const { project: projectId, provider, model, epoch } = w
    if (!current(db, ctx.research)) return
    if (chat.projectId !== projectId || chat.provider !== provider || chat.model !== model) return
    // Only the latest turn's numeric counters. Never store provider wire data.
    if (meter?.reports)
      db.prepare('INSERT OR REPLACE INTO research_usage VALUES(?,?,?,?,?,?,?)').run(
        ctx.conversationId,
        ctx.research.audience,
        meter.reports,
        meter.input,
        meter.cached,
        meter.output,
        tools,
      )
    else db.prepare('DELETE FROM research_usage WHERE chat=?').run(ctx.conversationId)
    if (skip || ctx.research.epoch !== epoch) {
      // A one-shot release may prevent retaining either side of the exchange.
      // A host-confirmed count is still useful. Never carry the input, output,
      // operation arguments, identifiers or a model-written plan across here.
      if (run && w.request && publicPart && ctx.research.epoch === epoch) {
        const { prompts, answer, progress } = publicPart
        const receipt = { prompts, answer, receiptOnly: true }
        if (!safePair(receipt) || !appendWindow(db, w, receipt, progress, ctx.research, state))
          bad('对话已更新，未写入本次工作台进度。')
      }
      if (run && w.request) updateRun(db, w, run, 'complete')
      return
    }
    const anchor = chat.messages.findLastIndex((m) => m.role === 'you')
    if (anchor >= 0 && chat.messages[anchor].text.trim() === prompts.at(-1)) pair.anchor = anchor
    const appended = appendWindow(db, w, pair, task, ctx.research, state)
    if (run && w.request) {
      if (!appended) bad('另一页面已更新窗口，未合并过时回复。')
      updateRun(db, w, run, 'complete')
    }
  }, true)
}
// Match file identity, not a user-supplied suffix. A plugin export renamed
// inside the same filesystem must remain private. Read in autocommit mode so
// a concurrent export is covered even after project selection.
const { localIdentity } = files
function withLocalOutputs(fn) {
  return use((db) => {
    const match = db.prepare('SELECT 1 FROM local_only_files WHERE identity=?')
    const denied = new Set()
    const result = fn(
      (st) => denied.has(localIdentity(st)) || !!match.get(localIdentity(st)),
      (st) => denied.add(localIdentity(st)),
    )
    if (denied.size) {
      // Remember only the filesystem identity. No paths, headers or samples.
      db.exec('BEGIN IMMEDIATE')
      const add = db.prepare('INSERT OR IGNORE INTO local_only_files VALUES(?)')
      for (const value of denied) add.run(value)
      db.exec('COMMIT')
    }
    return result
  })
}

// Internal bridge only. A public library action can never name a source file.
export function persistOutput(request) {
  const { projectId, source, path, expected, chat, epoch, expiry, plugin, mode } = request
  const {
    work,
    workIdentity,
    projectId: savedIn,
  } = use(
    (db) =>
      request.destination
        ? consumeOutput(db, { ...request, output: path })
        : { ...checkedWork(db, getProject(db, projectId)), projectId },
    true,
  )
  const workspace = new Workspace(work)
  const check = () => {
    verifyWorkFd(work, workIdentity, workspace.fd)
    if (chat && !activeContext({ research: { chat, epoch, expiry } })) bad('授权已撤销，未写入。')
  }
  try {
    check()
    workspace.protect(protectedProjectPaths(work))
    const result = writeOutput(workspace, path, source, expected, check, undefined, (st) => {
      use(
        (db) =>
          db.prepare('INSERT OR IGNORE INTO local_only_files VALUES(?)').run(localIdentity(st)),
        true,
      )
    })
    if (result.saved && savedIn && mode === 'save' && plugin) {
      result.reference = use(
        (db) => recordDocument(db, workspace, savedIn, plugin, path, request.generation),
        true,
      )
      result.projectId = savedIn
    }
    return result
  } catch {
    bad('保存失败，请检查子目录是否存在、文件名和项目权限。不能写入链接或受保护的目录。')
  } finally {
    workspace.close()
  }
}

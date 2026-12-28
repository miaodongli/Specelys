// This library stores local projects and conversations. A project uses its
// selected folder locally. Only a filtered working copy is visible to Core.
import { schema, audienceFor, enabled, sessionState, invalidate } from './research/records.mjs'
import { expiration, overview } from './research/view.mjs'
import { manage } from './research/manage.mjs'
import { operate } from './research/tool.mjs'
import { observe, fingerprint } from './research/evidence.mjs'
import { checkText } from './contract.mjs'
import { Workspace, writeOutput } from './artifacts.mjs'
import { locations, files } from './platform/index.mjs'
import { permissionSchema, permissionSettings, storeFor } from './permissions/store.mjs'
import { DatabaseSync } from 'node:sqlite'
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
    db.exec(ddl + ';' + schema + ';' + permissionSchema)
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
  return { role: m.role, text, service, ...(activity ? { activity } : {}) }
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
  const original = db.prepare('SELECT * FROM contexts WHERE chat=?').get(id)
  if (original && row.provider === provider && row.model === model) {
    const pairs = JSON.parse(original.pairs)
    const lastBoundary = row.messages.findLastIndex((m) => m.role === 'boundary')
    // An omitted or ineligible reply can leave a hole anywhere in the
    // displayed log. Match only a recorded user position and its own answer.
    const confirmed = pairs.filter((pair) => {
      const { anchor } = pair
      if (
        pair.portable === false ||
        !Number.isSafeInteger(anchor) ||
        anchor <= lastBoundary ||
        anchor >= index
      )
        return false
      const message = prefix[anchor]
      if (message?.role !== 'you' || message.text.trim() !== pair.prompts.at(-1)) return false
      for (let i = anchor + 1; i < index; i++) {
        const m = prefix[i]
        if (m.role === 'agent') return m.text === pair.answer
        if (m.role === 'you' || m.role === 'boundary') return false
      }
      return false
    })
    if (confirmed.length)
      db.prepare('INSERT INTO contexts VALUES(?,?,?)').run(
        fork.id,
        JSON.stringify([...JSON.parse(original.scope).slice(0, 5), 0]),
        JSON.stringify(confirmed),
      )
  }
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
      existing.some((m, i) => m.role !== messages[i].role || m.text !== messages[i].text)
    )
      bad('这条会话已有其他修改，已保护原记录。请从侧栏重新打开。')
    if (
      old.provider !== provider ||
      old.model !== model ||
      messages.slice(existing.length).some((m) => m.role === 'boundary')
    ) {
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
export async function projectFile({ projectId, path, preview = false }) {
  const { workspace, check } = browserWorkspace(projectId)
  try {
    const bytes = await workspace.readFile(path, preview)
    check()
    return bytes
  } catch (e) {
    fileError(e)
  } finally {
    workspace.close()
  }
}

export function library(data, identity) {
  if (data.action === 'listFiles') return listFiles(data)
  if (data.action === 'folders') return folders(data.path)
  if (data.action === 'createFolder') return createFolder(data.path, data.name)
  return use((db) => {
    switch (data.action) {
      case 'permissions':
        return permissionSettings(db, data)
      case 'index': {
        const disks = drives()
        return {
          projects: db
            .prepare('SELECT * FROM projects ORDER BY rowid DESC')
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
          if (data.op !== 'view')
            db.prepare('INSERT INTO chats VALUES(?,?,?,?,?,?,?)').run(
              id,
              data.projectId,
              data.provider,
              data.model,
              '新对话',
              Date.now(),
              '[]',
            )
        }
        if (chat.projectId !== data.projectId) bad()
        return manage(db, chat, data, identity)
      }
      case 'renameChat':
        return renameChat(db, data)
      case 'forkChat':
        return forkChat(db, data)
      case 'readChat':
        return readChat(db, data.id)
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
  }, ['addProject', 'saveChat', 'preference', 'renameChat', 'forkChat', 'research', 'permissions'].includes(data.action))
}

// Resume only paired text from this project, this credential and this model.
// Never replay an executable action, a local file name, Shell receipt or access grant.
export function prepareContext(
  { projectId = '', conversationId = '', provider, model = '', state },
  identity,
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
    const scope = JSON.stringify([
      projectId,
      provider,
      model || '',
      research.audience,
      'research-v1:' + fingerprint(state),
      research.epoch,
    ])
    const row = db.prepare('SELECT * FROM contexts WHERE chat=?').get(conversationId)
    const pairs =
      enabled(research) && row?.scope === scope ? JSON.parse(row.pairs).filter(safePair) : []
    return {
      ...folder,
      scope,
      conversationId,
      pairs,
      research,
      layers: overview(db, research, state),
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
export function safePair({ prompts, answer }) {
  try {
    for (const text of prompts) checkText(text)
    if (typeof answer !== 'string' || answer.length > 24000) return false
    for (let i = 0; i < answer.length; i += 2200) checkText(answer.slice(i, i + 2400))
    return true
  } catch {
    return false
  }
}
export function remember(
  ctx,
  prompts,
  answer,
  portable = true,
  { skip = false, meter, tools = 0 } = {},
) {
  if (!ctx?.scope || !prompts.length || !answer) return
  if (!enabled(ctx.research)) return
  skip ||= !safePair({ prompts, answer })
  const pairs = [...ctx.pairs, { prompts, answer, ...(portable ? {} : { portable: false }) }]
  let size = 0
  for (let i = pairs.length - 1; i >= 0; i--) {
    size += pairs[i].answer.length + pairs[i].prompts.join('').length
    if (i < pairs.length - 1 && size > 24000) {
      pairs.splice(0, i + 1)
      break
    }
  }
  use((db) => {
    const chat = readChat(db, ctx.conversationId)
    const [projectId, provider, model, , , epoch] = JSON.parse(ctx.scope)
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
    if (skip || ctx.research.epoch !== epoch) return
    const anchor = chat.messages.findLastIndex((m) => m.role === 'you')
    if (anchor >= 0 && chat.messages[anchor].text.trim() === prompts.at(-1))
      pairs.at(-1).anchor = anchor
    db.prepare('INSERT OR REPLACE INTO contexts VALUES(?,?,?)').run(
      ctx.conversationId,
      ctx.scope,
      JSON.stringify(pairs),
    )
  }, true)
  if (!skip && ctx.research.epoch === JSON.parse(ctx.scope)[5]) ctx.pairs = pairs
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
export function persistOutput({ projectId, source, path, expected, chat, epoch, expiry }) {
  const { work, workIdentity } = use((db) => checkedWork(db, getProject(db, projectId)), true)
  const workspace = new Workspace(work)
  const check = () => {
    verifyWorkFd(work, workIdentity, workspace.fd)
    if (chat && !activeContext({ research: { chat, epoch, expiry } })) bad('授权已撤销，未写入。')
  }
  try {
    check()
    workspace.protect(protectedProjectPaths(work))
    return writeOutput(workspace, path, source, expected, check, undefined, (st) => {
      use(
        (db) =>
          db.prepare('INSERT OR IGNORE INTO local_only_files VALUES(?)').run(localIdentity(st)),
        true,
      )
    })
  } catch {
    bad('保存失败，请检查子目录是否存在、文件名和项目权限。不能写入链接或受保护的目录。')
  } finally {
    workspace.close()
  }
}

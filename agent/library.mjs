// This library stores local projects and conversations. A project uses its
// selected folder locally. Only a filtered working copy is visible to Core.
import { Workspace, writeOutput } from './artifacts.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { PublicError, isProvider, validModelId } from './providers.mjs'

const bad = (message = '本机项目或会话信息无效。') => {
  throw new PublicError(message)
}
const validId = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
const validModel = (m) => m === '' || validModelId(m)
const home = () =>
  process.env.HOME && isAbsolute(process.env.HOME)
    ? resolve(process.env.HOME)
    : bad('没有可用的用户主目录。')
const privateRoot = () => join(home(), '.specelys')
function database() {
  const dir = privateRoot()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = lstatSync(dir)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077 ||
    realpathSync(dir) !== dir
  )
    bad('SPS 本机数据目录权限异常，请检查 ~/.specelys。')
  const file = join(dir, 'library.sqlite')
  const old = lstatSync(file, { throwIfNoEntry: false })
  if (old && (!old.isFile() || old.nlink !== 1 || old.uid !== process.getuid())) bad()
  const db = new DatabaseSync(file)
  try {
    chmodSync(file, 0o600)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
    db.exec(ddl)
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

const sameOrBelow = (path, dir) => path === dir || path.startsWith(dir + '/')

// WSL 1 uses drvfs. WSL 2 presents each drive over 9p. An abandoned /mnt/x
// directory, a network share, or an unrelated Linux mount isn't a local disk.
function drives() {
  const mounted = new Map()
  let info
  try {
    info = readFileSync('/proc/self/mountinfo', 'utf8')
  } catch {
    return []
  }
  for (const line of info.split('\n')) {
    const [mount, details] = line.split(' - ')
    if (!details) continue
    const [fs, source, options] = details.split(' ')
    if (fs !== 'drvfs' && !(fs === '9p' && options?.includes('aname=drvfs'))) continue
    const letter = /^([a-z]):(?:\\134|\\)?$/i.exec(source)?.[1]?.toUpperCase()
    if (!letter) continue
    const fields = mount.split(' ')
    if (fields[3] !== '/' || !fields[4]?.startsWith('/') || fields[4] === '/') continue
    const path = fields[4].replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)))
    mounted.set(letter, { path, letter })
  }
  return [...mounted.values()].sort((a, b) => a.letter.localeCompare(b.letter, 'en'))
}
const driveAt = (path, disks) => disks.find((disk) => sameOrBelow(path, disk.path))
const secrets = new Set(['.ssh', '.gnupg', '.codex', '.specelys', '.aws', '.kube'])
function restricted(path, disk) {
  if (
    ['/dev', '/proc', '/sys', '/run', '/etc', '/root', '/mnt/wsl', '/mnt/wslg'].some((x) =>
      sameOrBelow(path, x),
    )
  )
    return true
  const parts = disk ? path.slice(disk.path.length + 1).split('/') : path.split('/')
  return parts.some((name) => secrets.has(disk ? name.toLowerCase().replace(/[. ]+$/, '') : name))
}
function nativePath(input, disks) {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || input.length > 4096)
    bad('请指定一个本机文件夹。')
  let path = input.trim().replace(/^"(.+)"$/, '$1')
  if (/^\\\\(?:wsl\.localhost|wsl\$)\\Ubuntu(?:\\|$)/i.test(path))
    path = path.replace(/^\\\\(?:wsl\.localhost|wsl\$)\\Ubuntu/i, '').replaceAll('\\', '/') || '/'
  if (/^[A-Za-z]:(?:[\\/]|$)/.test(path)) {
    const disk = disks.find((d) => d.letter === path[0].toUpperCase())
    if (!disk) bad('该 Windows 磁盘尚未挂载到 Ubuntu，或当前无法访问。')
    // Use the actual mount target, including a nonstandard WSL automount root.
    path = join(disk.path, resolve('/', path.slice(2).replaceAll('\\', '/')))
  }
  if (path === '~' || path.startsWith('~/')) path = join(home(), path.slice(1))
  if (!isAbsolute(path)) bad('请使用完整的 Ubuntu 或 Windows 文件夹路径。')
  return resolve(path)
}
function canonical(input, disks) {
  let path = nativePath(input, disks)
  if (restricted(path, driveAt(path, disks))) bad('请选择普通项目文件夹。')
  try {
    path = realpathSync(path)
    if (!lstatSync(path).isDirectory()) bad()
  } catch {
    bad('找不到这个文件夹，或没有权限访问。')
  }
  if (restricted(path, driveAt(path, disks))) bad('请选择普通项目文件夹。')
  return path
}
const display = (path, disk) =>
  disk ? disk.letter + ':\\' + path.slice(disk.path.length + 1).replaceAll('/', '\\') : path
function places(disks) {
  const roots = []
  function add(kind, name, input) {
    try {
      const path = canonical(input, disks)
      // Opening the handle checks permissions without listing the drive or home.
      opendirSync(path).closeSync()
      roots.push({ kind, name, path, displayPath: display(path, driveAt(path, disks)) })
    } catch {
      // A single offline disk or inaccessible start directory must not block the picker.
    }
  }
  for (const disk of disks) add('drive', display(disk.path, disk), disk.path)
  add('root', 'Ubuntu 根目录', '/')
  add('home', '主目录', process.env.HOME)
  add('start', '启动目录', process.env.SPS_START_DIRECTORY)
  return roots
}
function breadcrumbs(path, disk) {
  let current = disk?.path || '/'
  const crumbs = [{ name: disk ? display(current, disk) : 'Ubuntu 根目录', path: current }]
  for (const name of path.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, name)
    crumbs.push({ name, path: current })
  }
  return crumbs
}
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
function children(path, disks) {
  let names
  try {
    names = readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    // A Dirent with an unknown type can cause Node to stat every entry. On
    // DrvFS a single protected entry would otherwise fail the entire listing.
    try {
      names = readdirSync(path).filter((name) => {
        try {
          return lstatSync(join(path, name)).isDirectory()
        } catch {
          return false
        }
      })
    } catch {
      bad('无法列出子文件夹，请检查访问权限。')
    }
  }
  return names
    .map((name) => ({ name, path: join(path, name) }))
    .filter((d) => !restricted(d.path, driveAt(d.path, disks)))
    .sort(
      (a, b) => order.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    )
}
function writableDirectory(path) {
  if (path === '/') return false
  try {
    accessSync(path, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}
function folders(input, disks = drives()) {
  if (input === undefined || input === '')
    return {
      path: '',
      displayPath: '',
      parent: '',
      roots: places(disks),
      dirs: [],
      crumbs: [],
      canUse: false,
    }
  const path = canonical(input, disks)
  const disk = driveAt(path, disks)
  return {
    path,
    displayPath: display(path, disk),
    parent: path === '/' || path === disk?.path ? '' : dirname(path),
    roots: [],
    dirs: children(path, disks),
    crumbs: breadcrumbs(path, disk),
    canUse: writableDirectory(path),
  }
}
function createFolder(input, name) {
  const disks = drives()
  const path = canonical(input, disks)
  if (path === '/') bad('请先进入可写的项目目录。')
  const disk = driveAt(path, disks)
  if (
    typeof name !== 'string' ||
    !name ||
    name !== name.trim() ||
    name === '.' ||
    name === '..' ||
    /[\\/\x00-\x1f]/.test(name) ||
    (disk &&
      (/[<>:"|?*]/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)))
  )
    bad('请输入单个有效的文件夹名称。')
  const target = join(path, name)
  if (restricted(target, disk)) bad('请选择普通项目文件夹。')
  try {
    mkdirSync(target, { mode: 0o700 })
  } catch (e) {
    if (e.code === 'EEXIST') bad('已有同名文件或文件夹，请换一个名称。')
    bad('无法新建文件夹，请检查名称和写入权限。')
  }
  return folders(target, disks)
}
// Project history stores an absolute path. Only the checked descriptor is used
// for a running session. Never expose the identity in a browser response.
function project({ id, path }, disks) {
  const disk = driveAt(path, disks)
  const name = disk?.path === path ? display(path, disk) : basename(path) || path
  return { id, name, path, work: path, ...(disk ? { displayPath: display(path, disk) } : {}) }
}

const changed = '项目目录已移动、替换或无法访问。为保护文件，本轮未启动。'
const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
function directoryStat(path) {
  if (!isAbsolute(path) || path === '/' || resolve(path) !== path) bad(changed)
  const st = lstatSync(path, { bigint: true })
  if (!st.isDirectory() || realpathSync(path) !== path) bad(changed)
  return st
}
function sameDirectory(a, b) {
  return a.isDirectory() && b.isDirectory() && a.dev === b.dev && a.ino === b.ino
}
function identify(st, disk) {
  // DrvFS creation time can be absent and device numbers change on remount.
  // Keep the entire Windows file ID. Folder contents may change on each turn.
  return disk ? 'drvfs:' + disk.letter + ':' + st.ino : st.ino + ':' + st.birthtimeNs
}
export function verifyWorkFd(work, workIdentity, fd) {
  try {
    const disk = driveAt(work, drives())
    if (restricted(work, disk)) bad(changed)
    const current = directoryStat(work)
    const pinned = fstatSync(fd, { bigint: true })
    if (sameDirectory(current, pinned) && identify(pinned, disk) === workIdentity) return true
  } catch {}
  bad(changed)
}

function getProject(db, id) {
  if (!validId(id)) bad()
  const row = db.prepare('SELECT * FROM projects WHERE id=?').get(id)
  if (!row) bad('未找到该项目。')
  return row
}

// The older schema only recorded the dedicated child's identity. Verify it
// through the same parent handle before adopting the original selected root.
function verifyLegacy(row, root, disk, workIdentity) {
  const name = basename(row.work)
  if (dirname(row.work) !== row.path || !/^SPS-工作区(?:-[a-f0-9]{8})?$/.test(name)) bad(changed)
  const fd = openSync(row.path, directoryFlags)
  try {
    const child = directoryStat(row.work)
    const fromParent = lstatSync('/proc/self/fd/' + fd + '/' + name, { bigint: true })
    if (!sameDirectory(child, fromParent) || !sameDirectory(root, fstatSync(fd, { bigint: true })))
      bad(changed)
    if (child.dev !== root.dev || (child.birthtimeNs > 0n && root.birthtimeNs > child.birthtimeNs))
      bad(changed)
    // 0.5 stored inode:birthtime for both Linux and Windows drives.
    const kind = row.identity.startsWith('drvfs:') ? disk : undefined
    if (identify(child, kind) !== row.identity) bad(changed)
    verifyWorkFd(row.path, workIdentity, fd)
  } finally {
    closeSync(fd)
  }
}
function checkedWork(db, row, disks = drives()) {
  const disk = driveAt(row.path, disks)
  let workIdentity
  try {
    if (restricted(row.path, disk)) bad(changed)
    const root = directoryStat(row.path)
    workIdentity = identify(root, disk)
    if (row.work === row.path) {
      if (row.identity !== workIdentity) bad(changed)
    } else {
      verifyLegacy(row, root, disk, workIdentity)
    }
  } catch {
    bad(changed)
  }
  if (row.work !== row.path) {
    // Called inside the same transaction as project lookup. Files, project
    // IDs, chat IDs and committed contexts are left in their original places.
    db.prepare('UPDATE projects SET work=path,identity=? WHERE id=?').run(workIdentity, row.id)
  }
  return { work: row.path, workIdentity }
}
function addProject(db, input) {
  const disks = drives()
  const path = canonical(input, disks)
  const disk = driveAt(path, disks)
  if (path === '/') bad('请选择具体项目目录，不能把整个 Ubuntu 系统作为工作区。')
  let root
  try {
    root = directoryStat(path)
  } catch {
    bad(changed)
  }
  let found = db.prepare('SELECT * FROM projects WHERE path=?').get(path)
  if (!found && disk) {
    // A case-sensitive Windows folder may also contain two distinct projects.
    found = db
      .prepare('SELECT * FROM projects')
      .all()
      .find((row) => {
        if (row.path.toLowerCase() !== path.toLowerCase()) return false
        try {
          return sameDirectory(root, directoryStat(row.path))
        } catch {
          return false
        }
      })
  }
  if (found) {
    checkedWork(db, found, disks)
    return project(found, disks)
  }
  if (!writableDirectory(path)) bad('请选择有写入权限的项目目录。')
  const id = randomUUID()
  db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(id, path, path, identify(root, disk))
  return project({ id, path }, disks)
}

function existingDirectory(path) {
  try {
    return (
      !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() && realpathSync(path) === path
    )
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(e.code)) return false
    bad('无法核实项目内的私有目录，本轮未启动。')
  }
}

// Only inspect known credential locations. Never walk a project tree or read
// any file contents. Results are host paths for the sandbox, never model input.
export function protectedProjectPaths(work) {
  const disks = drives()
  const disk = driveAt(work, disks)
  if (!isAbsolute(work) || work === '/' || resolve(work) !== work || restricted(work, disk))
    bad(changed)
  const hidden = new Set()
  const roots = new Set([work])
  function inside(path) {
    const key = (p) => (disk ? p.toLowerCase() : p)
    if (path && sameOrBelow(key(path), key(work))) return join(work, path.slice(work.length))
  }
  const linuxHome = inside(home())
  if (linuxHome) roots.add(linuxHome)
  let windowsHome
  const profile = process.env.SPS_WINDOWS_HOME || process.env.USERPROFILE
  if (profile) {
    try {
      windowsHome = nativePath(profile, disks)
    } catch {
      // The Windows profile may refer to an unmounted volume.
    }
  }
  if (windowsHome) {
    const known = inside(windowsHome)
    if (known) roots.add(known)
  } else {
    // With no profile hint, examine just the first level of a drive's Users
    // directory, and only if the selected project itself contains that folder.
    for (const volume of disks) {
      const users = inside(join(volume.path, 'Users'))
      if (!users || !existingDirectory(users)) continue
      try {
        for (const name of readdirSync(users)) roots.add(join(users, name))
      } catch (e) {
        if (!['ENOENT', 'EACCES', 'EPERM'].includes(e.code)) bad(changed)
      }
    }
  }
  for (const root of roots) {
    if (!existingDirectory(root)) continue
    for (const name of secrets) {
      const path = join(root, name)
      if (existingDirectory(path)) hidden.add(path)
    }
  }
  for (const path of ['/mnt/wsl', '/mnt/wslg']) {
    if (inside(path) && existingDirectory(path)) hidden.add(path)
  }
  return [...hidden].sort()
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
  return { role: m.role, text, service }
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
    const replies = row.messages
      .map((m, i) => ({ m, i }))
      .filter(({ m, i }) => i > lastBoundary && m.role === 'agent')
    // A truncated or redacted history may not align. Never guess at a cut.
    const tail = replies.slice(-pairs.length)
    if (
      pairs.length &&
      pairs.length === tail.length &&
      pairs.every((p, n) => p.answer === tail[n].m.text)
    ) {
      const confirmed = pairs.filter((_, n) => tail[n].i < index)
      if (confirmed.length)
        db.prepare('INSERT INTO contexts VALUES(?,?,?)').run(
          fork.id,
          original.scope,
          JSON.stringify(confirmed),
        )
    }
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
    )
      db.prepare('DELETE FROM contexts WHERE chat=?').run(id)
  }
  const updated = Date.now()
  const title = old?.title || suggestTitle(messages)
  db.prepare(
    'INSERT INTO chats VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,model=excluded.model,title=excluded.title,updated=excluded.updated,messages=excluded.messages',
  ).run(id, projectId, provider, model, title, updated, JSON.stringify(messages))
  return { id, projectId, provider, model, title, updated }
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

export function library(data) {
  if (data.action === 'listFiles') return listFiles(data)
  if (data.action === 'folders') return folders(data.path)
  if (data.action === 'createFolder') return createFolder(data.path, data.name)
  return use((db) => {
    switch (data.action) {
      case 'index': {
        const disks = drives()
        return {
          projects: db
            .prepare('SELECT * FROM projects ORDER BY rowid DESC')
            .all()
            .map((row) => project(row, disks)),
          chats: db
            .prepare(
              "SELECT id, projectId, provider, model, title, updated FROM chats WHERE messages <> '[]' ORDER BY updated DESC",
            )
            .all(),
          preference:
            JSON.parse(
              db.prepare('SELECT payload FROM preferences WHERE id=1').get()?.payload || 'null',
            ) ?? undefined,
        }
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
  }, ['addProject', 'saveChat', 'preference', 'renameChat', 'forkChat'].includes(data.action))
}

// Resume only paired text from this project, this credential and this model.
// Never replay an executable action, a local file name, Shell receipt or access grant.
export function prepareContext(
  { projectId = '', conversationId = '', provider, model = '' },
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
    const folder = projectId ? checkedWork(db, getProject(db, projectId)) : { work: undefined }
    if (projectId) {
      folder.localOutputs = withLocalOutputs
      folder.projectId = projectId
    }
    if (!conversationId || !identity) return folder
    const scope = JSON.stringify([projectId, provider, model || '', identity, 'local-sources-v1'])
    const row = db.prepare('SELECT * FROM contexts WHERE chat=?').get(conversationId)
    const pairs = row?.scope === scope ? JSON.parse(row.pairs) : []
    return { ...folder, scope, conversationId, pairs }
  }, !!projectId)
}
export function remember(ctx, prompts, answer) {
  if (!ctx?.scope || !prompts.length || !answer) return
  const pairs = [...ctx.pairs, { prompts, answer }]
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
    const [projectId, provider, model] = JSON.parse(ctx.scope)
    if (chat.projectId !== projectId || chat.provider !== provider || chat.model !== model) return
    db.prepare('INSERT OR REPLACE INTO contexts VALUES(?,?,?)').run(
      ctx.conversationId,
      ctx.scope,
      JSON.stringify(pairs),
    )
  }, true)
  ctx.pairs = pairs
}
export function messagesForCore(ctx) {
  return (ctx?.pairs || []).flatMap(({ prompts, answer }) => [
    ...prompts.map((text) => ({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text }],
    })),
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
  ])
}

// Match file identity, not a user-supplied suffix. A plugin export renamed
// inside the same filesystem must remain private. Read in autocommit mode so
// a concurrent export is covered even after project selection.
const localIdentity = (st) => [st.dev, st.ino, st.birthtimeNs].join(':')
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
export function persistOutput({ projectId, source, path, expected }) {
  const { work, workIdentity } = use((db) => checkedWork(db, getProject(db, projectId)), true)
  const workspace = new Workspace(work)
  const check = () => verifyWorkFd(work, workIdentity, workspace.fd)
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

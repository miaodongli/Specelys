// Native Windows uses fixed local volumes only. In particular, a UNC alias,
// a junction and a default C: relative path are not a project authorization.
import {
  lstatSync,
  realpathSync,
  readdirSync,
  accessSync,
  constants,
  mkdirSync,
  closeSync,
  openSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { PublicError } from '../../errors.mjs'
import { native, winName } from '../native.mjs'
import { pinRoot, close, checkedPath, stat } from '../handles.mjs'
import manifest from '../../../package.json' with { type: 'json' }
const bad = (message = '项目目录已移动、替换或当前无法安全访问。') => {
  throw new PublicError(message)
}
const home = () => realpathSync.native(process.env.HOME || process.env.USERPROFILE)
const data = () => join(home(), '.specelys')
const noLinks = (p) => realpathSync.native(p) === p && !lstatSync(p).isSymbolicLink()
export function privateDatabase() {
  const root = data()
  native.ensurePrivate(root, true)
  if (!noLinks(root)) bad()
  const file = join(root, 'library.sqlite')
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    try {
      closeSync(openSync(file, 'wx'))
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  if (!noLinks(file)) bad()
  // Do not resolve a transient journal by name between multiple checks.
  // The native verifier inspects each sidecar via a single share-delete handle.
  try {
    native.verifyDatabase(file)
  } catch {
    throw new PublicError('无法核验本机记录库或其日志文件的权限，请检查本机数据目录。')
  }
  return file
}
export function migrationCopy() {
  const file = join(data(), 'library.before-' + manifest.version + '.' + randomUUID() + '.sqlite')
  closeSync(openSync(file, 'wx'))
  return file
}
export function drives() {
  return native.localDrives().map((path) => ({ path, letter: path[0] }))
}
const restricted = new Set([
  '.ssh',
  '.gnupg',
  '.codex',
  '.specelys',
  '.aws',
  '.kube',
  '.azure',
  '.config',
  'appdata',
])
const systemNames = new Set([
  'windows',
  'programdata',
  'program files',
  'program files (x86)',
  'system volume information',
  '$recycle.bin',
  'recovery',
])
function safeVolume(input, disks, allowRoot = false) {
  if (
    typeof input !== 'string' ||
    !input.trim() ||
    input.length > 4096 ||
    /[\0-\x1f\u202a-\u202e\u2066-\u2069]/.test(input)
  )
    bad()
  let text = input
    .trim()
    .replace(/^"(.+)"$/, '$1')
    .replaceAll('/', '\\')
  if (text === '~' || text.startsWith('~\\')) text = home() + text.slice(1)
  if (!/^[a-z]:\\/i.test(text))
    bad('请选择本机磁盘上的完整路径。网络共享、设备路径和 WSL 路径未授权。')
  const drive = disks.find((d) => d.letter === text[0].toUpperCase())
  if (!drive) bad('该磁盘不属于可核验的本机固定磁盘。')
  const parts = text.slice(3).replace(/\\+$/, '').split('\\').filter(Boolean)
  if (!allowRoot && !parts.length) bad('请指定具体的文件夹。')
  if (
    parts.some((n) => n === '.' || n === '..' || !winName(n) || restricted.has(n.toLowerCase())) ||
    systemNames.has(parts[0]?.toLowerCase())
  )
    bad('请选择普通项目文件夹。')
  return join(drive.path, ...parts)
}
function folder(input, disks, allowRoot = false) {
  const path = safeVolume(input, disks, allowRoot)
  if (path === parse(path).root) return path
  try {
    const fd = pinRoot(path)
    try {
      return checkedPath(fd)
    } finally {
      close(fd)
    }
  } catch {
    bad('请检查该本机目录是否可访问，或路径中是否存在链接、重解析点或别名。')
  }
}
export function writableDirectory(path) {
  if (dirname(path) === path) return false
  try {
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function folders(input, disks = drives()) {
  const labels = { prompt: '粘贴本机文件夹路径', drives: '本机磁盘', places: '常用位置' }
  const entry = {
    path: '',
    displayPath: '',
    parent: '',
    labels,
    roots: [],
    dirs: [],
    crumbs: [],
    canUse: false,
  }
  if (input === undefined || input === '') {
    for (const d of disks)
      entry.roots.push({ kind: 'drive', name: d.path, path: d.path, displayPath: d.path })
    for (const [kind, name, value] of [
      ['home', '主目录', home()],
      ['start', '启动目录', process.env.SPS_START_DIRECTORY],
    ]) {
      try {
        const path = folder(value, disks)
        entry.roots.push({ kind, name, path, displayPath: path })
      } catch {}
    }
    return entry
  }
  const path = folder(input, disks, true)
  const dirs = []
  try {
    for (const d of readdirSync(path, { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      try {
        const target = safeVolume(join(path, d.name), disks)
        dirs.push({ name: d.name, path: target })
      } catch {}
    }
  } catch {
    bad('无法列出子文件夹，请检查访问权限。')
  }
  const crumbs = []
  for (let dir = path; ; dir = dirname(dir)) {
    crumbs.unshift({ name: basename(dir) || dir, path: dir })
    if (dirname(dir) === dir) break
  }
  return {
    ...entry,
    path,
    displayPath: path,
    parent: path === dirname(path) ? '' : dirname(path),
    dirs: dirs.sort((a, b) => order.compare(a.name, b.name)),
    crumbs,
    canUse: writableDirectory(path),
  }
}
export function createFolder(input, name) {
  if (
    typeof name !== 'string' ||
    !name ||
    !winName(name) ||
    name.includes('/') ||
    name !== name.trim()
  )
    bad('请使用有效的单个文件夹名称。')
  const disks = drives()
  const parent = folder(input, disks)
  const target = safeVolume(join(parent, name), disks)
  const fd = pinRoot(parent)
  try {
    mkdirSync(target)
  } catch {
    bad('创建文件夹失败，请检查名称与写入权限。')
  } finally {
    close(fd)
  }
  return folders(target, disks)
}
export function project({ id, path }) {
  return { id, name: basename(path) || path, path, work: path, displayPath: path }
}
const identity = (st) => 'ntfs:' + st.dev + ':' + st.ino + ':' + st.birthtimeNs
export function resolveProject(input, disks = drives()) {
  const path = folder(input, disks)
  const id = identity(lstatSync(path, { bigint: true }))
  return {
    path,
    identity: id,
    matches: (row) => row.identity === id && relative(row.path, path) === '',
  }
}
export function verifyWorkFd(work, expected, fd) {
  if (checkedPath(fd) !== work || identity(stat(fd)) !== expected) bad()
  return true
}
export function checkIdentity(row, disks = drives()) {
  const result = resolveProject(row.path, disks)
  if (row.work !== result.path || result.identity !== row.identity) bad()
  return result.identity
}
export function protectedProjectPaths(work) {
  const paths = []
  for (const dir of [work, home()]) {
    const suffix = relative(work, dir)
    if (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)) continue
    for (const sub of restricted) {
      const path = join(dir, sub)
      if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
        paths.push(realpathSync.native(path))
    }
  }
  return [...new Set(paths)]
}
export function externalPath(input) {
  const disks = drives()
  const path = safeVolume(input, disks)
  if (path === home() || dirname(path) === parse(path).root) bad()
  const root = folder(dirname(path), disks)
  const fd = pinRoot(root)
  try {
    if (!noLinks(path)) bad()
    const item = lstatSync(path, { bigint: true })
    if (item.isFile() && item.nlink === 1n)
      return { path, type: 'file', root, name: basename(path), item }
    if (item.isDirectory())
      return { path: folder(path, disks), type: 'directory', root: path, item }
    bad()
  } finally {
    close(fd)
  }
}
export function outsideEnvironment(root, markers, hidden) {
  for (let dir = root; dirname(dir) !== dir && dir !== home(); dir = dirname(dir)) {
    if (
      hidden(basename(dir)) ||
      markers.some((m) => !!lstatSync(join(dir, m), { throwIfNoEntry: false }))
    )
      return false
  }
  return true
}

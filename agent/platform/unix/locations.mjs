// Project paths, permissions and stable directory identities live here.
// Consumers store opaque ids and do not infer a host path from a UI label.
import {
  accessSync,
  fchmodSync,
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
import { randomUUID } from 'node:crypto'
import manifest from '../../../package.json' with { type: 'json' }
import { PublicError } from '../../errors.mjs'
import { darwin } from '../native.mjs'
const bad = (message = '本机项目或会话信息无效。') => {
  throw new PublicError(message)
}
const home = () =>
  process.env.HOME && isAbsolute(process.env.HOME)
    ? resolve(process.env.HOME)
    : bad('没有可用的用户主目录。')
const privateRoot = () => join(home(), '.specelys')

// Created only after privateDatabase validates the private directory. SQLite
// VACUUM INTO accepts an empty file and never replaces an earlier backup.
export function migrationCopy() {
  const path = join(
    privateRoot(),
    'library.before-' + manifest.version + '.' + randomUUID() + '.sqlite',
  )
  closeSync(openSync(path, 'wx', 0o600))
  return path
}

export function privateDatabase() {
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

  let fd
  try {
    fd = openSync(
      file,
      constants.O_CREAT | constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o600,
    )
    const current = fstatSync(fd)
    if (
      !current.isFile() ||
      current.nlink !== 1 ||
      current.uid !== process.getuid() ||
      (old && old.ino !== current.ino)
    )
      bad()
    fchmodSync(fd, 0o600)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  return file
}
const sameOrBelow = (path, dir) => path === dir || path.startsWith(dir + '/')

// WSL 1 uses drvfs. WSL 2 presents each drive over 9p. An abandoned /mnt/x
// directory, a network share, or an unrelated Linux mount isn't a local disk.
function drives() {
  if (darwin) return []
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
  if (
    darwin &&
    ['/System', '/Library', '/private/etc', '/private/var/db'].some((p) => sameOrBelow(path, p))
  )
    return true
  const parts = disk ? path.slice(disk.path.length + 1).split('/') : path.split('/')
  return parts.some((name) =>
    secrets.has(disk || darwin ? name.toLowerCase().replace(/[. ]+$/, '') : name),
  )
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
  if (!isAbsolute(path))
    bad(darwin ? '请使用完整的 macOS 文件夹路径。' : '请使用完整的 Ubuntu 或 Windows 文件夹路径。')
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
  add('root', darwin ? 'macOS 根目录' : 'Ubuntu 根目录', '/')
  add('home', '主目录', process.env.HOME)
  add('start', '启动目录', process.env.SPS_START_DIRECTORY)
  return roots
}
function breadcrumbs(path, disk) {
  let current = disk?.path || '/'
  const crumbs = [
    {
      name: disk ? display(current, disk) : darwin ? 'macOS 根目录' : 'Ubuntu 根目录',
      path: current,
    },
  ]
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
  const labels = {
    prompt: disks.length ? '粘贴 Windows 或 Ubuntu 路径' : '粘贴本机文件夹路径',
    drives: 'Windows 磁盘',
    places: disks.length ? 'Ubuntu 位置' : '本机位置',
  }
  if (input === undefined || input === '')
    return {
      path: '',
      displayPath: '',
      parent: '',
      labels,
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
    labels,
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

// The older schema only recorded the dedicated child's identity. Verify it
// through the same parent handle before adopting the original selected root.
function verifyLegacy(row, root, disk, workIdentity) {
  const name = basename(row.work)
  if (dirname(row.work) !== row.path || !/^SPS-工作区(?:-[a-f0-9]{8})?$/.test(name)) bad(changed)
  const fd = openSync(row.path, directoryFlags)
  try {
    const child = directoryStat(row.work)
    const fromParent = lstatSync(
      darwin ? join(row.path, name) : '/proc/self/fd/' + fd + '/' + name,
      { bigint: true },
    )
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
export function checkIdentity(row, disks) {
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

  return workIdentity
}
export function resolveProject(input, disks) {
  const path = canonical(input, disks)
  const disk = driveAt(path, disks)
  if (path === '/') bad('请选择具体项目目录，不能把整个系统作为工作区。')
  let root
  try {
    root = directoryStat(path)
  } catch {
    bad(changed)
  }

  return {
    path,
    identity: identify(root, disk),
    matches: disk
      ? (row) => {
          if (row.path.toLowerCase() !== path.toLowerCase()) return false
          try {
            return sameDirectory(root, directoryStat(row.path))
          } catch {
            return false
          }
        }
      : undefined,
  }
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

export { drives, folders, createFolder, project, writableDirectory }

// A literal typed or picked by the researcher. Resolve drive notation without
// accepting path traversal or translating a symlink into implicit authority.
export function outsideEnvironment(root, markers, hidden) {
  const target = driveAt(root, drives())?.path
  for (let dir = root; dir !== '/' && dir !== target && dir !== home(); dir = dirname(dir)) {
    if (
      hidden(basename(dir)) ||
      markers.some((m) => !!lstatSync(join(dir, m), { throwIfNoEntry: false }))
    )
      return false
  }
  return true
}
export function externalPath(input) {
  if (
    typeof input !== 'string' ||
    /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(input) ||
    input.split(/[\\/]/).some((n) => n === '.' || n === '..')
  )
    bad()
  const disks = drives()
  const path = nativePath(input, disks)
  const disk = driveAt(path, disks)
  if (
    restricted(path, disk) ||
    path === home() ||
    path === '/' ||
    dirname(path) === '/' ||
    path === disk?.path ||
    path === '/mnt' ||
    realpathSync(path) !== path
  )
    bad()
  const item = lstatSync(path, { bigint: true })
  if (item.isFile() && item.nlink === 1n)
    return { path, type: 'file', root: dirname(path), name: basename(path), item }
  if (item.isDirectory()) return { path, type: 'directory', root: path, item }
  bad()
}

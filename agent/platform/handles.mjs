// Linux uses /proc/self/fd. Darwin uses openat, renameatx_np and F_GETPATH.
// Windows keeps non-delete-sharing handles for every ancestor until release.
// Directory capabilities stay inside the bridge. Only regular files are read.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  mkdirSync,
  unlinkSync,
  linkSync,
  renameSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  fchmodSync,
  fsyncSync,
} from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'
import { native, windows, darwin, winName } from './native.mjs'
export class ArtifactError extends Error {}
const invalid = () => {
  throw new ArtifactError('unsafe_file')
}
const flags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | constants.O_NOCTTY
const directory = flags | constants.O_DIRECTORY
const held = new Map()
const validate = (name) => {
  if (!name || name === '.' || name === '..' || name.includes('/') || (windows && !winName(name)))
    invalid()
}
function winDir(path) {
  const root = parse(path).root
  if (!native.localDrives().includes(root)) invalid()
  const pins = []
  try {
    let current = root
    for (const part of path.slice(root.length).split(sep)) {
      validate(part)
      current = join(current, part)
      pins.push(native.pin(current, true))
    }
    if (realpathSync.native(path) !== path) invalid()
    return { path, pins }
  } catch (e) {
    for (const pin of pins.reverse()) pin.close()
    if (e instanceof ArtifactError) throw e
    throw Object.assign(new ArtifactError('unsafe_file'), { code: 'EACCES' })
  }
}
export function pinRoot(path) {
  if (windows) return winDir(path)
  let fd = openSync('/', directory)
  try {
    for (const part of path.slice(1).split('/')) {
      const next = child(fd, part)
      closeSync(fd)
      fd = next
    }
    return fd
  } catch (e) {
    closeSync(fd)
    throw e
  }
}
export function child(parent, name) {
  validate(name)
  if (windows) return winDir(join(parent.path, name))
  if (darwin) {
    try {
      return native.openAt(parent, name, 1)
    } catch {
      throw Object.assign(new ArtifactError('unsafe_file'), { code: 'EACCES' })
    }
  }
  return openSync(fdPath(parent, name), directory)
}
export function close(fd) {
  if (windows && typeof fd === 'object') {
    for (const pin of fd.pins.splice(0).reverse()) pin.close()
    return
  }
  try {
    closeSync(fd)
  } finally {
    if (windows) {
      held.get(fd)?.pin.close()
      held.delete(fd)
    }
  }
}
export function stat(fd) {
  return windows && typeof fd === 'object'
    ? lstatSync(fd.path, { bigint: true })
    : fstatSync(fd, { bigint: true })
}
export function checkedPath(fd) {
  if (darwin) return native.pathOf(fd)
  if (!windows) return realpathSync('/proc/self/fd/' + fd)
  const path = typeof fd === 'object' ? fd.path : held.get(fd)?.path
  if (!path || realpathSync.native(path) !== path) invalid()
  const st = lstatSync(path, { bigint: true })
  const pinned = stat(fd)
  if (st.dev !== pinned.dev || st.ino !== pinned.ino || st.isSymbolicLink()) invalid()
  return path
}
export function fdPath(fd, name = '') {
  if (name !== '') validate(name)
  if (windows || darwin) return join(checkedPath(fd), name)
  return '/proc/self/fd/' + fd + '/' + name
}
export function openInputAt(parent, name) {
  const path = fdPath(parent, name)
  if (darwin) return native.openAt(parent, name, 0)
  if (!windows) return openSync(path, flags)
  const pin = native.pin(path, false)
  try {
    const fd = openSync(path, 'r')
    held.set(fd, { path, pin })
    return fd
  } catch (e) {
    pin.close()
    throw e
  }
}
export function samePath(a, b) {
  return darwin ? a.normalize('NFC') === b.normalize('NFC') : a === b
}
export function makeDir(parent, name) {
  if (darwin) return native.changeAt(parent, name, '', 1)
  mkdirSync(fdPath(parent, name), { mode: 0o700 })
}
export function unlink(parent, name) {
  if (darwin) return native.changeAt(parent, name, '', 0)
  unlinkSync(fdPath(parent, name))
}
export function publish(parent, stage, name, replace) {
  if (darwin) {
    native.changeAt(parent, stage, name, replace ? 2 : 3)
    return true
  }
  const from = fdPath(parent, stage),
    to = fdPath(parent, name)
  if (replace) {
    renameSync(from, to)
    return true
  }
  linkSync(from, to)
  return false
}
export function stageFile(parent, name, source, mode, beforeCommit) {
  const path = fdPath(parent, name)
  let fd
  try {
    fd = darwin ? native.openAt(parent, name, 2) : openSync(path, 'wx', 0o600)
    writeFileSync(fd, Buffer.isBuffer(source) ? source : readFileSync(source))
    if (mode !== undefined && !windows) fchmodSync(fd, mode & 0o777)
    fsyncSync(fd)
    beforeCommit?.(stat(fd))
  } catch (e) {
    if (fd !== undefined) {
      closeSync(fd)
      fd = undefined
      unlink(parent, name)
    }
    throw e
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
export function ensureRoot(path) {
  if (resolve(path) !== path || parse(path).root === path) invalid()
}

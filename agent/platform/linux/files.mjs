// File capabilities are relative to a pinned directory. Never re-resolve a
// caller's project path as a substitute for a failed descriptor operation.
import { tmpdir } from 'node:os'
import {
  closeSync,
  constants,
  fstatSync,
  statfsSync,
  lstatSync,
  openSync,
  readdirSync,
  read,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readSync,
} from 'node:fs'
import { isAbsolute, resolve, relative, join, dirname, basename } from 'node:path'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  linkSync,
  renameSync,
  unlinkSync,
  realpathSync,
  fsyncSync,
  writeFileSync,
  chmodSync,
} from 'node:fs'

const readBytes = promisify(read)
const flags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW | constants.O_NOCTTY
const directory = flags | constants.O_DIRECTORY
const fdPath = (fd, entry = '') => {
  if (entry === '.' || entry === '..' || entry.includes('/')) throw new ArtifactError('unsafe_file')
  return '/proc/self/fd/' + fd + '/' + entry
}
const stat = (fd) => fstatSync(fd, { bigint: true })

export class ArtifactError extends Error {}
export const release = closeSync
export const readAt = readSync
export const localIdentity = (st) => [st.dev, st.ino, st.birthtimeNs].join(':')
export const accessMode = (st) => Number(st.mode & 0o777n)
export const privateMode = (st) => (accessMode(st) & 0o100) | 0o600
export const mayWrite = (mode) => Boolean(mode & 0o222)
export function temporary() {
  const base = realpathSync(tmpdir())
  const path = mkdtempSync(join(base, 'sps-work-'))
  const created = lstatSync(path, { bigint: true })
  return {
    path,
    close() {
      const now = lstatSync(path, { bigint: true, throwIfNoEntry: false })
      if (
        now?.isDirectory() &&
        now.dev === created.dev &&
        now.ino === created.ino &&
        dirname(path) === base &&
        realpathSync(path) === path
      )
        rmSync(path, { recursive: true, force: true })
    },
  }
}
export function overlaps(a, b) {
  return a === b || a.startsWith(b + '/') || b.startsWith(a + '/')
}

// A single path component per open, relative to a pinned directory descriptor.
// Never follow an intermediate symlink, including when the root is renamed.
export function descend(root, parts) {
  let parent = root
  try {
    for (const part of parts) {
      const next = openSync(fdPath(parent, part), directory)
      if (parent !== root) closeSync(parent)
      parent = next
    }
    return parent
  } catch (error) {
    if (parent !== root) closeSync(parent)
    throw error
  }
}

export function openFile(root, parts) {
  const name = parts.pop()
  const parent = descend(root, parts)
  try {
    const file = fdPath(parent, name)
    const entry = lstatSync(file, { bigint: true })
    if (!entry.isFile() || entry.nlink !== 1n || entry.dev !== stat(root).dev)
      throw new ArtifactError('unsafe_file')
    const fd = openSync(file, flags)
    try {
      const current = stat(fd)
      if (
        !current.isFile() ||
        current.nlink !== 1n ||
        current.dev !== entry.dev ||
        current.ino !== entry.ino
      )
        throw new ArtifactError('unsafe_file')
      return { name, fd, current }
    } catch (error) {
      closeSync(fd)
      throw error
    }
  } finally {
    if (parent !== root) closeSync(parent)
  }
}

export async function snapshot({ fd, current, name }, signal) {
  const bytes = Buffer.allocUnsafe(Number(current.size))
  for (let offset = 0; offset < bytes.length;) {
    signal.throwIfAborted()
    const { bytesRead } = await readBytes(fd, bytes, offset, bytes.length - offset, offset)
    if (!bytesRead) throw new ArtifactError('file_changed')
    offset += bytesRead
  }
  const after = stat(fd)
  if (
    after.nlink !== 1n ||
    after.size !== current.size ||
    after.ctimeNs !== current.ctimeNs ||
    after.mtimeNs !== current.mtimeNs
  )
    throw new ArtifactError('file_changed')
  return { name, bytes }
}

export function pinnedDirectory(workspace, fd, parts) {
  if (
    realpathSync('/proc/self/fd/' + fd) !== resolve(workspace.path, ...parts) ||
    stat(fd).dev !== stat(workspace.fd).dev
  )
    throw new ArtifactError('unsafe_file')
}

export function verifyFile(ws, path, file, expected) {
  if (realpathSync('/proc/self/fd/' + file.fd) !== resolve(ws.path, path))
    throw new ArtifactError('unsafe_file')
  if (expected && fileVersion(file.current) !== fileVersion(expected))
    throw new ArtifactError('file_changed')
}
export function metadata(ws, parts, visit) {
  const fd = descend(ws.fd, parts)
  try {
    pinnedDirectory(ws, fd, parts)
    const dev = stat(ws.fd).dev
    for (const name of readdirSync(fdPath(fd))) {
      visit(name, (onFile) => {
        const item = lstatSync(fdPath(fd, name), { bigint: true })
        if (item.dev !== dev) return
        if (item.isDirectory()) return { name, kind: 'directory' }
        if (item.isFile() && item.nlink === 1n) {
          onFile?.(item)
          return { name, kind: 'file', size: Number(item.size) }
        }
      })
    }
    pinnedDirectory(ws, fd, parts)
  } finally {
    if (fd !== ws.fd) closeSync(fd)
  }
}
export class PinnedRoot {
  constructor(path) {
    if (!isAbsolute(path) || path === '/' || resolve(path) !== path)
      throw new Error('invalid workspace')
    this.path = path
    this.masks = []
    const root = openSync('/', directory)
    try {
      this.fd = descend(root, path.slice(1).split('/'))
    } finally {
      closeSync(root)
    }
  }

  // Use the same exclusions for the process namespace and local file handoff.
  // Resolve relative to the checked root, never via a path supplied by a model.
  protect(directories, sensitive) {
    const paths = [...directories]
    for (const name of sensitive) {
      const file = lstatSync(fdPath(this.fd, name), { throwIfNoEntry: false })
      if (file?.isFile()) paths.push(resolve(this.path, name))
    }
    for (const path of new Set(paths)) {
      const local = relative(this.path, path)
      const parts = local.split('/')
      if (!local || parts.includes('..') || isAbsolute(local))
        throw new Error('invalid protected path')
      const last = parts.pop()
      const parent = descend(this.fd, parts)
      try {
        const info = lstatSync(fdPath(parent, last))
        if (!info.isDirectory() && !info.isFile()) throw new Error('invalid protected path')
        this.masks.push({ local, directory: info.isDirectory() })
      } finally {
        if (parent !== this.fd) closeSync(parent)
      }
    }
  }

  close() {
    if (this.fd == null) return
    closeSync(this.fd)
    this.fd = undefined
  }
}
// Stage on the same filesystem and link without replacement on first save.
// Only the trusted workbench can confirm a replacement after a conflict.
export function fileVersion(st) {
  return createHash('sha256')
    .update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/'))
    .digest('hex')
}

export function commit(workspace, parts, source, expected, recheck, mode, beforeCommit) {
  const name = parts.pop()
  const parent = descend(workspace.fd, parts)
  const destination = fdPath(parent, name)
  const stage = fdPath(parent, '.sps-' + randomUUID())
  let staged = false
  try {
    if (
      realpathSync('/proc/self/fd/' + parent) !== resolve(workspace.path, ...parts) ||
      stat(parent).dev !== stat(workspace.fd).dev
    )
      throw new ArtifactError('unsafe_file')
    const previous = lstatSync(destination, { bigint: true, throwIfNoEntry: false })
    if (previous) {
      if (!previous.isFile() || previous.nlink !== 1n) throw new ArtifactError('unsafe_file')
      const version = fileVersion(previous)
      if (expected !== version) return { conflict: true, version }
    } else if (expected != null) return { conflict: true }
    if (Buffer.isBuffer(source)) writeFileSync(stage, source, { flag: 'wx', mode: 0o600 })
    else copyFileSync(source, stage, constants.COPYFILE_EXCL)
    staged = true
    if (mode !== undefined) chmodSync(stage, mode & 0o777)
    const fd = openSync(stage, flags)
    try {
      fsyncSync(fd)
      beforeCommit?.(stat(fd))
    } finally {
      closeSync(fd)
    }
    recheck()
    if (realpathSync('/proc/self/fd/' + parent) !== resolve(workspace.path, ...parts))
      throw new ArtifactError('unsafe_file')
    if (previous) {
      const now = lstatSync(destination, { bigint: true })
      if (!now.isFile() || fileVersion(now) !== expected || now.nlink !== 1n)
        return { conflict: true }
      renameSync(stage, destination)
      staged = false
    } else {
      linkSync(stage, destination)
    }
    return { saved: true, path: resolve(workspace.path, ...parts, name) }
  } finally {
    if (staged) unlinkSync(stage)
    if (parent !== workspace.fd) closeSync(parent)
  }
}
function marked(fd, markers) {
  return markers?.some((name) => lstatSync(fdPath(fd, name), { throwIfNoEntry: false }))
}

export function parents(ws, file, markers) {
  const parts = file.split('/').slice(0, -1)
  let parent = ws.fd
  const dir = []
  try {
    if (marked(parent, markers)) throw new ArtifactError('unsafe_file')
    for (const name of parts) {
      dir.push(name)
      pinnedDirectory(ws, parent, dir.slice(0, -1))
      try {
        mkdirSync(fdPath(parent, name), { mode: 0o700 })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
      const next = openSync(fdPath(parent, name), directory)
      if (parent !== ws.fd) closeSync(parent)
      parent = next
      if (marked(parent, markers)) throw new ArtifactError('unsafe_file')
    }
    pinnedDirectory(ws, parent, dir)
  } finally {
    if (parent !== ws.fd) closeSync(parent)
  }
}

// Only names can be cached by directory stamp. A file edited in place
// doesn't bump its parent: re-stat every candidate, including previously
// protected paths. Avoid coarse/remote mounts and the current timestamp tick.
export function walk(ws, { skip, skipDirectory, markers, tooLarge, index }, visit) {
  const listings = new Map()
  // WSL's ext4 and tmpfs have reliable directory timestamps. DrvFS and
  // unknown file systems fall back to enumerating the directory each time.
  let cache = false
  if (index) {
    if (skipDirectory(basename(ws.path))) throw new ArtifactError('environment_root')
    try {
      cache = [0xef53, 0x01021994].includes(statfsSync(fdPath(ws.fd)).type)
    } catch {
      // The cache is optional. Normal descriptor checks still apply.
    }
  }
  const stableBefore = BigInt(Date.now() - 1000) * 1_000_000n
  let count = 0
  let reused = 0
  let listed = 0
  const seen = new Set()
  function list(fd, parts) {
    pinnedDirectory(ws, fd, parts)
    const st = fstatSync(fd, { bigint: true })
    const key = String(st.dev) + ':' + st.ino
    if (seen.has(key)) return
    seen.add(key)
    if (marked(fd, markers)) {
      if (!parts.length) throw new ArtifactError('environment_root')
      return
    }
    const stamp = cache && st.ctimeNs < stableBefore ? fileVersion(st) : undefined
    const prior = stamp && index.get(key)
    let names
    if (prior && prior.stamp === stamp) {
      names = prior.names
      reused++
    } else {
      names = readdirSync(fdPath(fd))
      listed++
    }
    if (stamp) listings.set(key, { stamp, names })
    for (const name of names) {
      const path = [...parts, name].join('/')
      if (skip(name, path)) continue
      if (++count > 100000 || parts.length > 80) throw tooLarge()
      const item = lstatSync(fdPath(fd, name), { bigint: true, throwIfNoEntry: false })
      if (!item || item.dev !== st.dev) continue
      if (item.isDirectory()) {
        if (skipDirectory(name)) continue
        let next
        try {
          next = openSync(fdPath(fd, name), directory)
          list(next, [...parts, name])
        } catch (e) {
          if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) throw e
        } finally {
          if (next !== undefined) closeSync(next)
        }
      } else if (item.isFile() && item.nlink === 1n) visit(path, item)
    }
  }
  list(ws.fd, [])
  return { index: listings, reused, listed }
}

export function bytesOf(ws, path, expected, file, maxFile, conflict) {
  const { fd, current } = file
  try {
    if (fileVersion(current) !== fileVersion(expected) || current.size > BigInt(maxFile))
      throw conflict()
    const bytes = readFileSync(fd)
    if (
      fileVersion(fstatSync(fd, { bigint: true })) !== fileVersion(current) ||
      realpathSync('/proc/self/fd/' + fd) !== join(ws.path, path)
    )
      throw conflict()
    return bytes
  } finally {
    closeSync(fd)
  }
}

export function removeCopy(ws, path) {
  let parent
  try {
    const parts = path.split('/'),
      name = parts.pop()
    parent = descend(ws.fd, parts)
    pinnedDirectory(ws, parent, parts)
    unlinkSync(fdPath(parent, name))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  } finally {
    if (parent !== undefined && parent !== ws.fd) closeSync(parent)
  }
}

export function guardEnvironment(ws, parts, markers) {
  for (let n = 0; n <= parts.length; n++) {
    const fd = descend(ws.fd, parts.slice(0, n))
    try {
      pinnedDirectory(ws, fd, parts.slice(0, n))
      if (marked(fd, markers)) throw new ArtifactError('environment_root')
    } finally {
      if (fd !== ws.fd) closeSync(fd)
    }
  }
}

// The server duplicates this pinned descriptor directly via procfs.
export const transferPackage = (fd, _stat, consume) => consume(fd)

// Local handoff from the sandbox's pinned /work to the workbench. No host
// paths or bytes are included in tool results sent back to Core.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, read } from 'node:fs'
import { isAbsolute, resolve, relative } from 'node:path'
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
const fdPath = (fd, entry) => '/proc/self/fd/' + fd + '/' + entry
const stat = (fd) => fstatSync(fd, { bigint: true })
export const chunkSize = 96 * 1024

const hints = {
  no_project: '请先选择项目。',
  type_required:
    '仅凭元数据无法唯一判断文件类型。请直接询问用户这份文件的类型和列的含义，不要尝试读取原件或猜测。',
  invalid_files: '请按顺序指定工作区中的普通文件。',
  unsafe_file: '请提供项目内相对路径，避免链接或目录穿越。',
  missing_files: '未找到输入文件，请核对相对路径。',
  file_size: '输入文件必须非空，每份至多 100 MB，合计至多 100 MB。',
  file_changed: '文件在读取期间发生变化，请等写入完成后重试。',
  workspace_unavailable: '当前会话没有可交付文件的工作区。',
  read_failed: '生成文件无法读取，请检查文件是否完整可读。',
}

class ArtifactError extends Error {}

export function failure(code, index) {
  if (!Object.hasOwn(hints, code)) code = 'read_failed'
  return { ok: false, code, hint: hints[code], ...(index == null ? {} : { index }) }
}

function components(path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.endsWith('/.') ||
    path.length > 4096 ||
    /[\x00-\x1f\x7f\\]/.test(path) ||
    /^[a-z]:/i.test(path)
  )
    throw new ArtifactError('unsafe_file')
  const local = path.startsWith('/work/') ? path.slice(6) : path
  const parts = local.split('/').filter((part) => part !== '.')
  if (!parts.length || parts.some((part) => !part || part === '..'))
    throw new ArtifactError('unsafe_file')
  return parts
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

function safeParts(path, masks) {
  const parts = components(path)
  const local = parts.join('/').toLowerCase()
  for (const mask of masks) {
    const hidden = mask.local.toLowerCase()
    if (local === hidden || local.startsWith(hidden + '/')) throw new ArtifactError('unsafe_file')
  }
  return parts
}

export function openInput(root, path, masks) {
  const parts = safeParts(path, masks)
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

async function snapshot({ fd, current, name }, signal) {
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

// Browser actions accept canonical relative names only. Do not resolve schemes,
// dotfiles or the agent's /work alias in the filesystem layer.
export function browserParts(path, masks) {
  if (path === '') return []
  const parts = safeParts(path, masks)
  if (
    parts.join('/') !== path ||
    parts.some(
      (name) =>
        name.startsWith('.') ||
        /[:\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(name) ||
        /^(?:id_(?:rsa|ed25519|ecdsa|dsa)|credentials\.json|auth\.json|.*\.(?:pem|key|p12|pfx))$/i.test(
          name,
        ),
    )
  )
    throw new ArtifactError('unsafe_file')
  return parts
}

export function pinnedDirectory(workspace, fd, parts) {
  if (
    realpathSync('/proc/self/fd/' + fd) !== resolve(workspace.path, ...parts) ||
    stat(fd).dev !== stat(workspace.fd).dev
  )
    throw new ArtifactError('unsafe_file')
}

function unchanged(workspace, path, before) {
  const file = openInput(workspace.fd, path, workspace.masks)
  try {
    if (
      fileVersion(file.current) !== fileVersion(before) ||
      realpathSync('/proc/self/fd/' + file.fd) !== resolve(workspace.path, path)
    )
      throw new ArtifactError('file_changed')
  } finally {
    closeSync(file.fd)
  }
}

export class Workspace {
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
  protect(directories) {
    const paths = [...directories]
    for (const name of ['.env', '.netrc', '.npmrc', '.pypirc', '.git-credentials']) {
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

  // One user-selected folder per request. Only stat metadata is returned.
  listFiles({ path, query = '', offset = 0, locate = '' }) {
    if (
      typeof query !== 'string' ||
      query.length > 255 ||
      typeof locate !== 'string' ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw new ArtifactError('invalid_files')
    const parts = browserParts(path, this.masks)
    const fd = descend(this.fd, parts)
    try {
      pinnedDirectory(this, fd, parts)
      const rootDev = stat(this.fd).dev
      const entries = []
      const term = query.trim().toLowerCase()
      for (const name of readdirSync('/proc/self/fd/' + fd)) {
        if (!name.toLowerCase().includes(term)) continue
        try {
          browserParts(path ? path + '/' + name : name, this.masks)
          const item = lstatSync(fdPath(fd, name), { bigint: true })
          if (item.dev !== rootDev) continue
          if (item.isDirectory()) entries.push({ name, kind: 'directory' })
          else if (item.isFile() && item.nlink === 1n)
            entries.push({ name, kind: 'file', size: Number(item.size) })
        } catch (e) {
          if (!(e instanceof ArtifactError) && !['EACCES', 'EPERM', 'ENOENT'].includes(e.code))
            throw e
        }
      }
      pinnedDirectory(this, fd, parts)
      const sorter = new Intl.Collator('zh-CN', { numeric: true })
      entries.sort((a, b) =>
        a.kind === b.kind ? sorter.compare(a.name, b.name) : a.kind === 'directory' ? -1 : 1,
      )
      const limit = 100
      const index = locate
        ? entries.findIndex((entry) => entry.name === locate)
        : Math.min(offset, Math.max(0, entries.length - 1))
      if (index < 0) throw new ArtifactError('missing_files')
      const start = Math.floor(index / limit) * limit
      return {
        path,
        offset: start,
        total: entries.length,
        entries: entries.slice(start, start + limit),
      }
    } finally {
      if (fd !== this.fd) closeSync(fd)
    }
  }

  async readFile(path, preview) {
    const parts = browserParts(path, this.masks)
    if (!parts.length) throw new ArtifactError('unsafe_file')
    const file = openInput(this.fd, path, this.masks)
    try {
      if (realpathSync('/proc/self/fd/' + file.fd) !== resolve(this.path, path))
        throw new ArtifactError('unsafe_file')
      if (file.current.size > 100_000_000n) throw new ArtifactError('file_size')
      if (preview && file.current.size > 16_000_000n) throw new ArtifactError('preview_size')
      const { bytes } = await snapshot(file, new AbortController().signal)
      unchanged(this, path, file.current)
      return bytes
    } finally {
      closeSync(file.fd)
    }
  }

  // Validate the entire batch before emitting its first byte. A failed second
  // file must leave the current document and the browser's transfer buffer intact.
  async collect(paths, signal, authorize) {
    if (this.fd == null) return failure('workspace_unavailable')
    if (!Array.isArray(paths) || !paths.length || paths.length > 512)
      return failure('invalid_files')
    const files = []
    let total = 0n,
      index = 0
    try {
      for (const path of paths) {
        index = files.length
        const file = openInput(this.fd, path, this.masks)
        files.push(file)
        const size = file.current.size
        total += size
        if (!size || size > 100_000_000n || total > 100_000_000n)
          throw new ArtifactError('file_size')
      }
      // Apply policy to the exact opened inode before reading the body.
      if (authorize) {
        for (index = 0; index < files.length; index++) {
          const rejection = authorize(components(paths[index]).join('/'), files[index])
          if (rejection) return failure(rejection, index)
        }
      }
      const result = []
      for (index = 0; index < files.length; index++)
        result.push(await snapshot(files[index], signal))
      return { ok: true, files: result }
    } catch (error) {
      if (error instanceof ArtifactError) return failure(error.message, index)
      if (error.code === 'ENOENT') return failure('missing_files', index)
      if (['ELOOP', 'ENOTDIR'].includes(error.code)) return failure('unsafe_file', index)
      return failure('read_failed', index)
    } finally {
      for (const { fd } of files) closeSync(fd)
    }
  }
}

// Stage on the same filesystem and link without replacement on first save.
// Only the trusted workbench can confirm a replacement after a conflict.
export function fileVersion(st) {
  return createHash('sha256')
    .update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/'))
    .digest('hex')
}

export function writeOutput(workspace, path, source, expected, recheck, mode, beforeCommit) {
  const parts = safeParts(path, workspace.masks)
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

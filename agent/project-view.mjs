// The original project fd belongs ONLY to the local handoff. Do not mount it
// and try to retrofit per-file masks: new files, aliases and rename races would
// be visible to every Core tool. Shell and all of its children get a different tree.
import {
  constants,
  openSync,
  closeSync,
  readFileSync,
  mkdirSync,
  lstatSync,
  fstatSync,
  realpathSync,
  readdirSync,
  unlinkSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import {
  Workspace,
  descend,
  pinnedDirectory,
  fileVersion,
  openInput,
  writeOutput,
} from './artifacts.mjs'
import {
  fileKind,
  identify,
  metadataHeader,
  ordinaryContent,
  privateDirectory,
  privateName,
  needsType,
  userType,
} from './identify.mjs'
import { PublicError } from './providers.mjs'

const maxFile = 100_000_000
const maxBytes = 512 * 1024 * 1024
const dirFlags = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW
const at = (fd, name = '') => '/proc/self/fd/' + fd + '/' + name
const hash = (b) => createHash('sha256').update(b).digest('hex')
const conflict = () =>
  new PublicError('项目文件有外部修改，或目标属于本地保护范围。已保留原文件，请核对后再试。')
const hidden = (ws, path) =>
  ws.masks.some(
    (m) =>
      path.toLowerCase() === m.local.toLowerCase() ||
      path.toLowerCase().startsWith(m.local.toLowerCase() + '/'),
  )

function parents(ws, file) {
  const parts = file.split('/').slice(0, -1)
  let parent = ws.fd
  const dir = []
  try {
    for (const name of parts) {
      dir.push(name)
      pinnedDirectory(ws, parent, dir.slice(0, -1))
      try {
        mkdirSync(at(parent, name), { mode: 0o700 })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
      }
      const next = openSync(at(parent, name), dirFlags)
      if (parent !== ws.fd) closeSync(parent)
      parent = next
    }
    pinnedDirectory(ws, parent, dir)
  } finally {
    if (parent !== ws.fd) closeSync(parent)
  }
}

function walk(ws, visit) {
  let count = 0
  const seen = new Set()
  function list(fd, parts) {
    pinnedDirectory(ws, fd, parts)
    const st = fstatSync(fd, { bigint: true })
    const key = String(st.dev) + ':' + st.ino
    if (seen.has(key)) return
    seen.add(key)
    for (const name of readdirSync(at(fd))) {
      const path = [...parts, name].join('/')
      if (privateName(name) || hidden(ws, path)) continue
      if (++count > 100000 || parts.length > 80)
        throw new PublicError('项目过大，无法完整建立隔离工作区。请选取本次使用的子目录。')
      const item = lstatSync(at(fd, name), { bigint: true, throwIfNoEntry: false })
      if (!item || item.dev !== st.dev) continue
      if (item.isDirectory()) {
        if (privateDirectory(name)) continue
        let next
        try {
          next = openSync(at(fd, name), dirFlags)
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
}

function bytesOf(ws, path, expected) {
  const { fd, current } = openInput(ws.fd, path, ws.masks)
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

function versionOf(ws, path) {
  const { fd, current } = openInput(ws.fd, path, ws.masks)
  try {
    return fileVersion(current)
  } finally {
    closeSync(fd)
  }
}

export class ProjectView {
  constructor(project, check, sessionDir) {
    this.project = project
    this.check = check
    this.entries = new Map()
    this.protected = new Map()
    this.questions = new Map()
    this.confirmed = new Map()
    this.localDir = sessionDir ? undefined : mkdtempSync(join(tmpdir(), 'sps-work-'))
    this.shell = new Workspace(sessionDir ?? this.localDir)
    if (
      this.shell.path === project.path ||
      this.shell.path.startsWith(project.path + '/') ||
      project.path.startsWith(this.shell.path + '/')
    ) {
      this.close()
      throw conflict()
    }
  }

  refresh(withOutputs) {
    if (withOutputs) return withOutputs((isLocal, protect) => this.projectFiles(isLocal, protect))
    return this.projectFiles(() => false)
  }
  projectFiles(isLocal, protect = () => {}) {
    this.check()
    const pending = new Set(this.entries.keys())
    this.protected.clear()
    let size = 0
    walk(this.project, (path, st) => {
      const version = fileVersion(st)
      const kind = fileKind(path)
      if (kind === 'data' || st.size > BigInt(maxFile) || isLocal(st)) {
        if (kind === 'data' && (needsType(path) || identify(path).tier !== 3)) protect(st)
        this.protected.set(path, st)
        return
      }
      size += Number(st.size)
      if (size > maxBytes)
        throw new PublicError('普通文件超过工作副本容量，请选择本次需要的子目录。')
      const old = this.entries.get(path)
      if (old?.original === version) {
        // Refresh missing or replaced copies without ever following a link.
        try {
          if (versionOf(this.shell, path) === old.copy) {
            pending.delete(path)
            return
          }
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
      }
      let bytes
      try {
        bytes = bytesOf(this.project, path, st)
      } catch (e) {
        if (['EACCES', 'ENOENT', 'EPERM'].includes(e.code)) return
        throw e
      }
      if (!ordinaryContent(path, bytes, kind)) {
        protect(st)
        this.protected.set(path, st)
        return
      }
      parents(this.shell, path)
      let copyVersion
      try {
        copyVersion = versionOf(this.shell, path)
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
      const mode = Number(st.mode & 0o777n)
      const result = writeOutput(
        this.shell,
        path,
        bytes,
        copyVersion,
        // The staging tree is isolated. Revalidate the project once after
        // the complete snapshot and on every commit to the real project.
        () => {},
        (mode & 0o100) | 0o600,
      )
      if (!result.saved) throw conflict()
      this.entries.set(path, {
        original: version,
        copy: versionOf(this.shell, path),
        digest: hash(bytes),
        mode,
      })
      pending.delete(path)
    })
    for (const p of pending) {
      let parent
      try {
        const parts = p.split('/'),
          name = parts.pop()
        parent = descend(this.shell.fd, parts)
        pinnedDirectory(this.shell, parent, parts)
        unlinkSync(at(parent, name))
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      } finally {
        if (parent !== undefined && parent !== this.shell.fd) closeSync(parent)
      }
      this.entries.delete(p)
    }
    this.check()
  }

  // Sync changed plain files only. Never infer deletion from a missing copy.
  // A new generated file can be handed to a plugin, but cannot replace an
  // unprojected original, including one created after the turn began.
  flush() {
    this.check()
    let size = 0
    walk(this.shell, (path, st) => {
      const previous = this.entries.get(path)
      const copy = fileVersion(st)
      if (previous?.copy === copy) return
      if (this.protected.has(path) || hidden(this.project, path)) {
        // Treat a write to a shadow of a source as a blocked edit.
        throw conflict()
      }
      size += Number(st.size)
      if (size > maxBytes || st.size > BigInt(maxFile))
        throw new PublicError('写入文件过大，项目原件未被覆盖。')
      const bytes = bytesOf(this.shell, path, st)
      const digest = hash(bytes)
      if (previous?.digest === digest) {
        previous.copy = copy
        return
      }
      if (previous && !(previous.mode & 0o222)) throw conflict()
      const mode = previous?.mode ?? (Number(st.mode) & 0o100) | 0o600
      parents(this.project, path)
      const result = writeOutput(this.project, path, bytes, previous?.original, this.check, mode)
      if (!result.saved) throw conflict()
      this.entries.set(path, { original: versionOf(this.project, path), copy, digest, mode })
    })
    this.check()
  }

  // Narrow, local probes only for protected inputs the user referred to.
  info(path) {
    const st = this.protected.get(path)
    if (!st) return
    let hint = identify(path)
    if (hint.tier !== 1 && needsType(path)) {
      let file
      try {
        file = openInput(this.project.fd, path, this.project.masks)
        if (fileVersion(file.current) !== fileVersion(st)) throw conflict()
        hint = identify(path, metadataHeader(file.fd, path))
      } finally {
        if (file) closeSync(file.fd)
      }
    }
    if (hint.ask && this.confirmed.get(path) === fileVersion(st))
      hint = { tier: 3, confirmed: true }
    return { path, bytes: Number(st.size), ...hint }
  }
  // A reply confirms only a named or just-queried input. Never use an agent
  // argument, plugin message or previous file with the same name as consent.
  affirm(message, plugins = []) {
    const selected =
      plugins.some((p) =>
        [p.id, p.name].some(
          (v) => v.length >= 3 && message.toLowerCase().includes(v.toLowerCase()),
        ),
      ) &&
      /(?:使用|用|交给|请调|指定|选用|选择|插件)/.test(message) &&
      !/(?:什么|哪个|未知|还是|能否|是否|不确定|不要|别用|[?？])/.test(message)
    if (!selected && !userType(message)) return []
    const explicit = [...this.protected.keys()].filter((path) => message.includes(path))
    const accepted = []
    for (const [path, st] of this.protected) {
      const v = fileVersion(st)
      if (
        explicit.includes(path) ||
        (!explicit.length && this.questions.size === 1 && this.questions.get(path) === v)
      ) {
        this.confirmed.set(path, v)
        accepted.push(path)
      }
    }
    this.questions.clear()
    return accepted
  }
  authorize(path, { current, fd }) {
    if (path.split('/').some(privateName)) return 'unsafe_file'
    const st = this.protected.get(path)
    const version = fileVersion(current)
    if (!st) {
      // Never hand a new, unclassified project file to a running agent.
      return this.entries.get(path)?.original === version ? undefined : 'file_changed'
    }
    if (fileVersion(st) !== version) return 'file_changed'
    if (this.confirmed.get(path) === version) return
    let hint = identify(path)
    if (hint.tier !== 1 && needsType(path)) hint = identify(path, metadataHeader(fd, path))
    if (hint.tier !== 3) return
    this.questions.set(path, version)
    return 'type_required'
  }
  catalog(offset = 0) {
    const paths = [...this.protected.keys()].sort()
    const files = []
    for (const path of paths.slice(offset, offset + 24)) {
      if (path.length > 1024) continue
      try {
        files.push(this.info(path))
      } catch {
        files.push({ path, tier: 3, ask: true })
      }
    }
    return {
      ok: true,
      code: 'metadata',
      files,
      total: paths.length,
      ...(offset + 24 < paths.length ? { next: offset + 24 } : {}),
    }
  }
  askAbout(paths) {
    this.questions = new Map(paths.map((p) => [p, fileVersion(this.protected.get(p))]))
  }
  mentioned(message) {
    const out = []
    for (const name of this.protected.keys()) {
      if (message.includes(name)) out.push(this.info(name))
      if (out.length === 50) break
    }
    return out
  }
  close() {
    this.shell.close()
    if (this.localDir) {
      const root = this.localDir
      this.localDir = undefined
      if (realpathSync(root) === root && root.startsWith(join(tmpdir(), 'sps-work-')))
        rmSync(root, { recursive: true, force: true })
    }
  }
}

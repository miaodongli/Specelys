// The original project fd belongs ONLY to the local handoff. Do not mount it
// and try to retrofit per-file masks: new files, aliases and rename races would
// be visible to every Core tool. Shell and all of its children get a different tree.
import { files } from './platform/index.mjs'
import { createHash } from 'node:crypto'
import { Workspace, fileVersion, openInput, writeOutput } from './artifacts.mjs'
import {
  environmentMarkers,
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
const hash = (b) => createHash('sha256').update(b).digest('hex')
const conflict = () =>
  new PublicError('项目文件有外部修改，或目标属于本地保护范围。已保留原文件，请核对后再试。')
const hidden = (ws, path) =>
  ws.masks.some(
    (m) =>
      path.toLowerCase() === m.local.toLowerCase() ||
      path.toLowerCase().startsWith(m.local.toLowerCase() + '/'),
  )

function walk(ws, visit, index) {
  return files.walk(
    ws,
    {
      skip: (name, path) => privateName(name) || hidden(ws, path),
      skipDirectory: privateDirectory,
      markers: environmentMarkers,
      index,
      tooLarge: () => new PublicError('项目过大，无法完整建立隔离工作区。请选取本次使用的子目录。'),
    },
    visit,
  )
}
function bytesOf(ws, path, st) {
  return files.bytesOf(ws, path, st, openInput(ws.fd, path, ws.masks), maxFile, conflict)
}
function versionOf(ws, path) {
  const { fd, current } = openInput(ws.fd, path, ws.masks)
  try {
    return fileVersion(current)
  } finally {
    files.release(fd)
  }
}

export class ProjectView {
  constructor(project, check, sessionDir) {
    this.project = project
    this.check = check
    this.entries = new Map()
    this.directories = new Map()
    this.protected = new Map()
    this.questions = new Map()
    this.confirmed = new Map()
    this.localDir = sessionDir ? undefined : files.temporary()
    try {
      this.shell = new Workspace(sessionDir ?? this.localDir.path)
    } catch (error) {
      this.localDir?.close()
      throw error
    }
    if (files.overlaps(this.shell.path, project.path)) {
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
    const denied = new Map()
    let size = 0
    let read = 0
    let reused = 0
    const result = walk(
      this.project,
      (path, st) => {
        const version = fileVersion(st)
        const previous = this.protected.get(path)
        // A cached denial can never grant access. A changed identity or
        // revision must be classified again, even at the same relative path.
        if (previous && fileVersion(previous) === version) {
          denied.set(path, st)
          reused++
          return
        }
        const kind = fileKind(path)
        if (kind === 'data' || st.size > BigInt(maxFile) || isLocal(st)) {
          if (kind === 'data' && (needsType(path) || identify(path).tier !== 3)) protect(st)
          denied.set(path, st)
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
              reused++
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
          read++
        } catch (e) {
          if (['EACCES', 'ENOENT', 'EPERM'].includes(e.code)) return
          throw e
        }
        if (!ordinaryContent(path, bytes, kind)) {
          protect(st)
          denied.set(path, st)
          return
        }
        files.parents(this.shell, path)
        let copyVersion
        try {
          copyVersion = versionOf(this.shell, path)
        } catch (e) {
          if (e.code !== 'ENOENT') throw e
        }
        const mode = files.accessMode(st)
        const result = writeOutput(
          this.shell,
          path,
          bytes,
          copyVersion,
          // The staging tree is isolated. Revalidate the project once after
          // the complete snapshot and on every commit to the real project.
          () => {},
          files.privateMode(st),
        )
        if (!result.saved) throw conflict()
        this.entries.set(path, {
          original: version,
          copy: versionOf(this.shell, path),
          digest: hash(bytes),
          mode,
        })
        pending.delete(path)
      },
      this.directories,
    )
    for (const p of pending) {
      files.removeCopy(this.shell, p)
      this.entries.delete(p)
    }
    this.check()
    this.directories = result.index
    this.protected = denied
    return { read, reused, listed: result.listed, cachedDirectories: result.reused }
  }

  // Sync changed plain files only. Never infer deletion from a missing copy.
  // A new generated file can be handed to a plugin, but cannot replace an
  // unprojected original, including one created after the turn began.
  // Plan against the isolated tree before asking for a real project write.
  // A Shell command is not itself a request to write back a file.
  changes() {
    this.check()
    const changed = new Map()
    walk(this.shell, (path, st) => {
      const old = this.entries.get(path)
      const copy = fileVersion(st)
      if (old?.copy === copy) return
      if (this.protected.has(path) || hidden(this.project, path)) throw conflict()
      if (old?.digest === hash(bytesOf(this.shell, path, st))) {
        old.copy = copy
        return
      }
      changed.set(path, { copy, original: old?.original })
    })
    return changed
  }
  flush(authorized, guard) {
    this.check()
    const check = () => {
      this.check()
      guard?.()
    }
    let size = 0
    walk(this.shell, (path, st) => {
      const previous = this.entries.get(path)
      const copy = fileVersion(st)
      if (previous?.copy === copy) return
      if (authorized && authorized.get(path)?.copy !== copy) throw conflict()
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
      if (previous && !files.mayWrite(previous.mode)) throw conflict()
      const mode = previous?.mode ?? files.privateMode(st)
      check()
      files.parents(this.project, path, environmentMarkers)
      const result = writeOutput(this.project, path, bytes, previous?.original, check, mode)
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
        if (file) files.release(file.fd)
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
    this.localDir?.close()
    this.localDir = undefined
  }
}

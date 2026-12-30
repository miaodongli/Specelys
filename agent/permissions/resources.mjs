import { randomUUID } from 'node:crypto'
import { locations, files } from '../platform/index.mjs'
import { fileVersion, Workspace, openInput, browserParts, failure } from '../artifacts.mjs'
import {
  fileKind,
  privateDirectory,
  privateName,
  environmentMarkers,
  identify,
  metadataHeader,
  needsType,
  userType,
  ordinaryContent,
} from '../identify.mjs'
import { digest } from '../research/records.mjs'
import { fault } from './policy.mjs'

export const alias = (prefix) => prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20)
// Never resolve model-authored paths. The exact literals come from the
// researcher's current message; references expire with this turn.
export function takeReferences(input) {
  const refs = new Map()
  const substitute = (literal) => {
    if (refs.size >= 12 || literal.length > 4096) throw fault('unsafe_file')
    const key = alias('src')
    refs.set(key, literal)
    return '〔本机引用 ' + key + '〕'
  }
  const text = input.replace(
    /["“「]((?:\/|~\/|[A-Za-z]:[\\/]|\\\\)[^"”」\r\n]{1,4096})["”」]|(?:\/(?:home|mnt|Users|opt|srv|media|tmp|var|data)\/|~\/|[a-zA-Z]:[\\/]|\\\\(?:wsl\.localhost|wsl\$)\\Ubuntu\\)[^\s"'，。；！？、（）【】《》<>|]+/giu,
    (match, quoted, at, whole) => {
      if (!quoted && at > 0 && /[A-Za-z0-9:/]/.test(whole[at - 1])) return match
      if (quoted?.startsWith('/work/')) return match
      return substitute(quoted ?? match)
    },
  )
  return { text, refs }
}
export function selectResource(input) {
  const find = () => {
    const { path, type, root, name, item } = locations.externalPath(input)
    if (
      (name && privateName(name)) ||
      !locations.outsideEnvironment(root, environmentMarkers, privateDirectory)
    )
      throw fault('unsafe_file')
    const { identity } = locations.resolveProject(root, locations.drives())
    return {
      path,
      type,
      root,
      name,
      identity,
      stamp: type === 'file' ? fileVersion(item) : files.localIdentity(item),
    }
  }
  const target = find()
  const binding = digest(target)
  function verify() {
    try {
      if (digest(find()) === binding) return
    } catch {}
    throw fault('file_changed')
  }
  function open() {
    verify()
    const ws = new Workspace(target.root)
    try {
      locations.verifyWorkFd(target.root, target.identity, ws.fd)
      ws.protect(locations.protectedProjectPaths(target.root))
      files.guardEnvironment(ws, [], environmentMarkers)
      return ws
    } catch (e) {
      ws.close()
      throw e
    }
  }
  return { ...target, binding, verify, open }
}
function relative(ws, name) {
  const parts = browserParts(name, ws.masks)
  if (!parts.length || parts.slice(0, -1).some(privateDirectory) || privateName(parts.at(-1)))
    throw fault('unsafe_file')
  files.guardEnvironment(ws, parts.slice(0, -1), environmentMarkers)
  return name
}
// Used only after an approval for this exact selection. No general directory
// listing is returned when the requested purpose is package discovery.
export function listPackages(target) {
  const ws = target.open()
  try {
    const matches = []
    const add = (name) => {
      if (
        matches.length === 32 ||
        privateName(name) ||
        !/^[-a-z0-9_.]{1,128}\.(?:tar\.gz|tgz)$/i.test(name)
      )
        return
      const file = openInput(ws.fd, relative(ws, name), ws.masks)
      try {
        if (file.current.size <= 0 || file.current.size > 512n * 1024n * 1024n) return
        const stamp = fileVersion(file.current)
        matches.push({ name, stamp, target, size: Number(file.current.size) })
      } finally {
        files.release(file.fd)
      }
    }
    if (target.name) add(target.name)
    else
      files.metadata(ws, [], (name, get) => {
        if (/\.(?:tar\.gz|tgz)$/i.test(name) && get()?.kind === 'file') add(name)
      })
    target.verify()
    return matches
  } finally {
    ws.close()
  }
}
// The parent service duplicates only this already-open descriptor. No path
// supplied by a renderer or a tool ever reaches its archive reader.
export async function withPackage({ target, name, stamp }, fn) {
  const ws = target.open()
  try {
    const file = openInput(ws.fd, relative(ws, name), ws.masks)
    try {
      files.verifyFile(ws, name, file)
      if (fileVersion(file.current) !== stamp) throw fault('file_changed')
      return await files.transferPackage(file.fd, file.current, fn)
    } finally {
      files.release(file.fd)
    }
  } finally {
    ws.close()
  }
}
export async function resourceAccess({ refs, inputs, auth, context }, args) {
  const path = refs.get(args.source)
  if (!path) throw fault('invalid_reference')
  const target = selectResource(path)
  const mode = args.mode
  const purpose =
    mode === 'list'
      ? '仅列出名称，不读取正文'
      : mode === 'input'
        ? '仅本机交付，使用时核对文件身份'
        : '仅返回隔离筛选后的普通文本'
  const selected =
    target.type === 'directory'
      ? '所选目录内' + (args.file ? ' · ' + args.file.slice(0, 180) : '')
      : '仅此文件'
  await auth.require({
    kind: 'external',
    resource: target.binding,
    scope: mode,
    target: target.path,
    verify: target.verify,
    label:
      mode === 'list' ? '查看外部目录' : mode === 'input' ? '交给本机插件' : '读取外部普通文件',
    effect: selected + ' · ' + purpose,
  })
  const ws = target.open()
  try {
    if (mode === 'list') {
      if (target.name) throw fault('invalid_files')
      const prefix = args.file || ''
      const parts = browserParts(prefix, ws.masks)
      if (parts.some(privateDirectory)) throw fault('unsafe_file')
      files.guardEnvironment(ws, parts, environmentMarkers)
      const entries = []
      if (!context.localOutputs) throw fault('unsafe_file')
      context.localOutputs((_, protect) =>
        files.metadata(ws, parts, (name, get) => {
          if (
            privateDirectory(name) ||
            name.length > 140 ||
            entries.length >= 128 ||
            !safeName(name)
          )
            return
          const row = get((st) => {
            if (fileKind(name) === 'data') protect(st)
          })
          if (row) entries.push({ name, kind: row.kind })
        }),
      )
      target.verify()
      return { ok: true, entries }
    }
    if (target.name && args.file && args.file !== target.name) throw fault('unsafe_file')
    const name = relative(ws, target.name || args.file)
    const file = openInput(ws.fd, name, ws.masks)
    try {
      files.verifyFile(ws, name, file)
      const stamp = fileVersion(file.current)
      if (!context.localOutputs) throw fault('unsafe_file')
      const kind = fileKind(name)
      if (kind === 'data') context.localOutputs((_, protect) => protect(file.current))
      if (mode === 'input') {
        let hint = identify(name)
        if (hint.tier !== 1 && needsType(name)) hint = identify(name, metadataHeader(file.fd, name))
        if (hint.ask && !userType(auth.prompts.at(-1))) return failure('type_required')
        const id = alias('input')
        inputs.set(id, { target, name, stamp })
        return { ok: true, file: id, usage: '仅供本轮 plugin_call.files 使用' }
      }
      if (
        file.current.size > 1000000n ||
        !['code', 'config', 'document'].includes(kind) ||
        /\.(?:pdf|docx|rtf)$/i.test(name) ||
        context.localOutputs((isLocal) => isLocal(file.current))
      )
        return failure('unsafe_file')
      const { bytes } = await files.snapshot(file, auth.signal)
      if (!ordinaryContent(name, bytes)) {
        context.localOutputs((_, protect) => protect(file.current))
        return failure('unsafe_file')
      }
      files.verifyFile(ws, name, file)
      if (context.localOutputs((isLocal) => isLocal(file.current))) return failure('unsafe_file')
      auth.check()
      target.verify()
      const offset = args.offset || 0
      const text = bytes.toString('utf8')
      return {
        ok: true,
        text: text.slice(offset, offset + 8000),
        ...(text.length > offset + 8000 ? { next: offset + 8000 } : {}),
      }
    } finally {
      files.release(file.fd)
    }
  } finally {
    ws.close()
  }
}
export function safeName(value) {
  return (
    typeof value === 'string' &&
    !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]|sk-[\w-]{10}|[a-z0-9+/]{80}/i.test(value)
  )
}

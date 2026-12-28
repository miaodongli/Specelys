// Local handoff from the sandbox's pinned /work to the workbench. No host
// paths or bytes are included in tool results sent back to Core.
import { files } from './platform/index.mjs'
const { ArtifactError, snapshot, release, fileVersion } = files
export { fileVersion }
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
  return files.openFile(root, safeParts(path, masks))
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

function unchanged(workspace, path, before) {
  const file = openInput(workspace.fd, path, workspace.masks)
  try {
    files.verifyFile(workspace, path, file, before)
  } finally {
    release(file.fd)
  }
}
export class Workspace extends files.PinnedRoot {
  protect(directories) {
    super.protect(directories, ['.env', '.netrc', '.npmrc', '.pypirc', '.git-credentials'])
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

    const entries = []
    const term = query.trim().toLowerCase()
    files.metadata(this, parts, (name, entry) => {
      if (!name.toLowerCase().includes(term)) return
      try {
        browserParts(path ? path + '/' + name : name, this.masks)
        const item = entry()
        if (item) entries.push(item)
      } catch (e) {
        if (!(e instanceof ArtifactError) && !['EACCES', 'EPERM', 'ENOENT'].includes(e.code))
          throw e
      }
    })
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
  }
  async readFile(path, preview) {
    const parts = browserParts(path, this.masks)
    if (!parts.length) throw new ArtifactError('unsafe_file')
    const file = openInput(this.fd, path, this.masks)
    try {
      files.verifyFile(this, path, file)
      if (file.current.size > 100_000_000n) throw new ArtifactError('file_size')
      if (preview && file.current.size > 16_000_000n) throw new ArtifactError('preview_size')
      const { bytes } = await snapshot(file, new AbortController().signal)
      unchanged(this, path, file.current)
      return bytes
    } finally {
      release(file.fd)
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
      for (const { fd } of files) release(fd)
    }
  }
}

export function writeOutput(workspace, path, source, expected, recheck, mode, beforeCommit) {
  return files.commit(
    workspace,
    safeParts(path, workspace.masks),
    source,
    expected,
    recheck,
    mode,
    beforeCommit,
  )
}

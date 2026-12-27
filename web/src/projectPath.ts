// Paths displayed by the agent use /work; only the browser's project id and a
// canonical relative path cross the local file API. Never navigate to file://.
export type LocalTarget = { path: string; line?: number; folder?: boolean }

export function projectTarget(raw: string, root: string, code = false): LocalTarget | undefined {
  if (!root || !raw || raw.length > 8200 || /[\x00-\x1f\x7f\\]/.test(raw) || raw.startsWith('//'))
    return
  let name = raw
  const location = /(?:#L|:)([1-9]\d{0,7})(?::\d+|[-:]L?\d+)?$/.exec(name)
  if (location) name = name.slice(0, location.index)
  if (name.startsWith('sandbox:/work/')) name = name.slice(8)
  if (!code) {
    if (/[?#]/.test(name) || /%(?:2f|5c|00)/i.test(name)) return
    try {
      name = decodeURIComponent(name)
    } catch {
      return
    }
  }
  if (name.startsWith(root + '/')) name = name.slice(root.length + 1)
  else if (name.startsWith('/work/')) name = name.slice(6)
  else if (name.startsWith('./')) name = name.slice(2)
  else if (
    code &&
    (/\s/.test(name) || !/\.[a-z][a-z0-9]{0,11}$/i.test(name) || /[;()<>{}=\x60|*$]/.test(name))
  )
    return
  const folder = name.endsWith('/') || name === ''
  if (name.endsWith('/')) name = name.slice(0, -1)
  if (name.length > 4096 || /[:\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name)) return
  if (name && name.split('/').some((part) => !part || part.startsWith('.'))) return
  if (!name && !['/work/', 'sandbox:/work/', './', root + '/'].includes(raw)) return
  return {
    path: name,
    ...(folder ? { folder: true } : {}),
    ...(location ? { line: Number(location[1]) } : {}),
  }
}

export function viewKind(name: string) {
  if (/\.(html?|xhtml)$/i.test(name)) return 'html'
  if (/\.(png|webp|jpe?g|gif|avif|bmp)$/i.test(name)) return 'image'
  if (/\.(md|markdown)$/i.test(name)) return 'markdown'
  if (
    /\.(txt|log|py|pyi|js|jsx|mjs|cjs|ts|tsx|css|rs|cpp|c|h|java|go|sh|r|lua|tex|toml|xml|yaml|yml|ini|sql|jsonl|svg)$/i.test(
      name,
    ) ||
    (/\.json$/i.test(name) && !/\.[^.]+\.json$/i.test(name)) ||
    /^(LICENSE|README|Makefile)$/i.test(name)
  )
    return 'text'
  return 'other'
}
// Use a desktop path when SPS already knows the Windows drive mapping.
export function displayFilePath(project: { path: string; displayPath?: string }, relative: string) {
  if (project.displayPath && /^[A-Za-z]:\\/.test(project.displayPath))
    return project.displayPath.replace(/\\$/, '') + '\\' + relative.replaceAll('/', '\\')
  return joinPath(project.path, relative)
}
export const fileName = (path: string) => path.split('/').at(-1) || ''
export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const joinPath = (dir: string, name: string) => (dir ? dir + '/' + name : name)

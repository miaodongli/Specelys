// Only the local bridge sees metadata. Never infer a modality from signal samples.
// File kind and data access are separate: no identification outcome opens an original to Core.
import { basename, extname } from 'node:path'
import { files } from './platform/index.mjs'
import table from './input-types.json' with { type: 'json' }

const formats = table.formats.map(
  ({ name, ext, names, headers, intervals = [], parent, fallback }) => ({
    name,
    ext,
    parent,
    intervals,
    fallback: fallback ? new RegExp(fallback, 'iu') : null,
    stem: new RegExp(names, 'iu'),
    header: new RegExp(headers, 'iu'),
  }),
)
const suffix = (file) => extname(file).slice(1).toLowerCase()
const source = new Set(
  'js jsx mjs cjs ts tsx mts cts vue svelte css less sass scss html htm py pyw pyi pyx rs c cc cpp cxx h hpp hh hxx java kt kts scala swift go mod sum rb php cs csproj fs fsx ex exs erl hrl hs ml mli m mm r rmd qmd jl lua dart zig sol sql bash sh zsh fish bat cmd ps1 psm1 pl pm tcl cmake f f90 f95 asm s cu cuh toml ini cfg conf properties gradle mak proto graphql gql lock yaml yml'.split(
    ' ',
  ),
)
const docs = new Set(
  'md markdown rst adoc tex bib sty cls txt text org log typ rtf docx pdf'.split(' '),
)
const manuscript =
  /(?:^|[._ -])(paper|manuscript|thesis|note[s]?|report|readme|draft|references?|article)(?:[._ -]|$)|论文|稿件|草稿|文稿|综述|报告|说明|笔记/iu
const scientific =
  /(?:^|[._ -])(?:raw|spectrum|spectra|data|signal|trace|acquisition|sample|measurements?|readings?|survey|scan|instrument)\d*(?:[._ -]|$)|测量|原谱|光谱|谱图|数据|采集|原件|样品|扫描/iu
const shared = new Set(
  'csv tsv txt text asc dat dpt xlsx xls xlsm ods xlsb jdx dx jcamp jcamp-dx spc raw txt xy xye prn h5 hdf hdf5 nc npy npz mat opj opju bin json xml yaml yml log vamas xps dpt dif jcm'.split(
    ' ',
  ),
)
const namedSource =
  /^(?:makefile|cmakelists\.txt|dockerfile|rakefile|gemfile|procfile|license|readme|authors|changelog|notice|copying|requirements[-.\w]*\.txt)$/i
const secret =
  /^(?:\.|id_(?:rsa|dsa|ed25519|ecdsa)(?:\.|$)|(?:auth|credentials|secrets?|token)\.(?:json|ya?ml|toml)$|.*\.(?:key|pem|pfx|p12)$)/i
export const privateName = (n) =>
  secret.test(n) || /[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]/.test(n)
export const privateDirectory = (n) =>
  privateName(n) ||
  /^(?:__pycache__|__pypackages__|venv|virtualenv|site-packages|dist-packages|node_modules|bower_components|target|SPS-工作区|sps-work-.+)$/i.test(
    n,
  )

// Virtual environments can have any name. Match directory entries, never open
// the marker, execute an activation script, or blanket-hide "lib" or "env".
export const environmentMarkers = ['pyvenv.cfg', 'conda-meta']

export function fileKind(path) {
  const name = basename(path),
    ext = suffix(name)
  if (privateName(name)) return 'private'
  if (
    name
      .split('.')
      .slice(1, -1)
      .some(
        (e) =>
          formats.some((v) => v.ext.includes(e.toLowerCase())) ||
          /^(?:raw|csv|tsv|dat|spc|jdx|dx|xlsx?|npy|npz|mat|h5)$/i.test(e),
      )
  )
    return 'data'
  if (namedSource.test(name) || (source.has(ext) && !shared.has(ext))) return 'code'
  if (
    docs.has(ext) &&
    (manuscript.test(name) ||
      ['md', 'markdown', 'rst', 'tex', 'bib', 'typ', 'docx', 'pdf'].includes(ext))
  )
    return 'document'
  if (formats.some((v) => v.ext.includes(ext) || v.stem.test(name)) || scientific.test(name))
    return 'data'
  if (docs.has(ext)) return 'document'
  if (source.has(ext) || ['json', 'jsonc', 'json5', 'xml'].includes(ext)) return 'config'
  return 'data'
}

// Check structure locally while preparing ordinary text, never report matches or values.
// Table/array exports disguised as text/config are withheld. Do not use this to guess type.
const value = String.raw`[-+−]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eEdD][-+]?\d+)?`
// Consume a number and its separator once. In particular, never retry all
// possible digit splits in earlier fields if the last field is a trailing comma.
const numberAt = new RegExp(value, 'y')
const gapAt = /[ ,;\t|]+/y
function numericRow(line, code) {
  let at = 0
  while (line[at] === ' ' || line[at] === '\t') at++
  let fields = 0
  while (at < line.length) {
    numberAt.lastIndex = at
    if (!numberAt.test(line)) return false
    fields++
    at = numberAt.lastIndex
    if (at === line.length) break
    gapAt.lastIndex = at
    if (!gapAt.test(line)) return false
    // A trailing comma is common in source lists. In documents, exported
    // tables with an empty last column are still data.
    if (code && gapAt.lastIndex === line.length && /[,;|]/.test(line.slice(at))) return false
    at = gapAt.lastIndex
  }
  return fields >= 2
}

function hasTable(text, code) {
  // Treat literal escaped row boundaries as well as actual line breaks as
  // separators. Slice one row at a time, including a last row without LF.
  const eol = /[\r\n\u2028\u2029]|\\[rn]/g
  const dataPrefix =
    !code || /^(?:[^()\n]*\n){0,2}[ \t]*[-+−.\d][\d\s+.,−EeDd;:|_-]*(?:[\r\n]|$)/.test(text)
  let start = 0,
    escaped = false
  while (start < text.length) {
    const end = eol.exec(text)
    const row = text.slice(start, end?.index ?? text.length)
    const encoded = end?.[0].length === 2
    if (
      numericRow(row.includes('\\t') ? row.replaceAll('\\t', '\t') : row, code) &&
      (dataPrefix || encoded || escaped)
    )
      return true
    if (!end) break
    escaped = encoded
    start = eol.lastIndex
  }
  return false
}

const tabular = new RegExp(
  '(?:^|[\\t,;| ])' + value + '(?:[\\t,;| ]+)' + value + '(?=$|[\\t,;| ])',
  'm',
)
const dataKeys =
  /(?:^|[\s{,<>])["']?(?:raw|spectrum|spectra|points|readings|samples|wavenumber|x_values|y_values|intensities|signal|absorbance|counts|binding.energy|xydata|data_points|arrays|traces)["']?\s*(?:[=:>])/im
// Private encodings remain private in code and comments as well as notes.
// Scan tokens in one pass. Recognise folded data without decoding its bytes.
export function encodedContent(text) {
  if (
    /data:[^,\r\n]{0,128};base64,|-----BEGIN [^\n]{1,45}PRIVATE KEY-----|\bsk-[\w-]{12,}/i.test(
      text,
    )
  )
    return true
  let folded = 0
  for (const found of text.matchAll(/[a-zA-Z0-9+/_-]{32,}={0,2}|(?:\\x[a-f\d]{2}){12,}/g)) {
    const token = found[0]
    if (
      token.startsWith('\\x') ||
      token.length >= 128 ||
      /^(?:iVBORw0KGgo|\/9j\/|UEsDB|H4sI)/.test(token)
    )
      return true
    if (token.length >= 40 && /[A-Z0-9+/]/.test(token)) {
      folded += token.length
      if (folded >= 160) return true
    }
  }
  return false
}
export function ordinaryContent(path, bytes, kind = fileKind(path)) {
  if (!['code', 'config', 'document'].includes(kind)) return false
  const ext = suffix(path)
  if (ext === 'pdf')
    return (
      bytes.subarray(0, 5).toString() === '%PDF-' &&
      !bytes.includes('/EmbeddedFile') &&
      !bytes.includes('/Image')
    )
  if (ext === 'docx')
    return (
      bytes[0] === 80 &&
      bytes[1] === 75 &&
      bytes.includes('word/document.xml') &&
      !bytes.includes('word/embeddings/') &&
      !bytes.includes('word/media/')
    )
  if (bytes.includes(0)) return false
  const text = bytes.toString('utf8')
  if (
    /^\s*(?:##(?:TITLE|JCAMP|XYDATA)|VAMAS Surface Chemical|\[Data\]|BEGIN IONS|<\?xml[^>]*>\s*<(?:mzML|mzXML|xrdMeasurements))|(?:^|\n)[^\S\n]*##(?:XUNITS|XYDATA|DATATABLE)\s*=/i.test(
      text,
    )
  )
    return false
  if (hasTable(text, kind === 'code')) return false
  if (encodedContent(text)) return false
  if (kind === 'code') {
    if (dataKeys.test(text) && /(?:[-+]?\d{1,32}(?:\.\d{1,32})?\s*[,;]\s*){3}[-+]?\d/.test(text))
      return false
    return true
  }
  if (text.includes('\ufffd') || /-----BEGIN [^\n]{1,45}PRIVATE KEY-----/.test(text)) return false
  if (
    (kind === 'config' && dataKeys.test(text)) ||
    (kind === 'config' && /\[\s*[-+]?\d+(?:\.\d+)?\s*,\s*[-+]?\d+(?:\.\d+)?\s*[,\]]/.test(text))
  )
    return false
  if (
    /(?:^|\n)[^\S\n]*(?:wavenumber|raman shift|binding energy|wavelength|time|frequency|波数|波长|结合能|频率|化学位移)\s*(?:\([^)]*\))?\s*[,;\t]/i.test(
      text,
    )
  )
    return false
  if (['txt', 'text', 'log', ''].includes(ext)) {
    if (
      /^[^\S\r\n\u2028\u2029]*[-+−]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*(?:[,;|\t]|$)/m.test(
        text,
      )
    )
      return false
    if (tabular.test(text)) return false
  }
  return true
}

// Never consume a data row to extract the range. Accept only a declared interval
// in a filename, a textual header, or explicit local format metadata.
function axis(text) {
  const values = new Set()
  for (const match of text.matchAll(
    /(?:^|[^\d.])(\d{1,6})(?:\.0+)?\s*(?:-|–|—|~|至|到|_+|\.\.)\s*(\d{1,6})(?:\.0+)?(?![\d.])/g,
  )) {
    const [min, max] = [Number(match[1]), Number(match[2])].sort((a, b) => a - b)
    for (const format of formats)
      if (format.intervals.some(([low, high]) => min === low && max === high))
        values.add(format.name)
  }
  return [...values]
}

export function metadataHeader(fd, path) {
  const ext = suffix(path)
  const jcamp = ['jdx', 'jcamp', 'dx', 'jcamp-dx', 'jcm'].includes(ext)
  if (!jcamp && !['csv', 'tsv', 'txt', 'text', 'dat', 'xy', 'asc', 'dpt'].includes(ext)) return ''
  // Read one byte at a time, stop at the first line break for delimited files.
  // A non-header first token stops the probe. Never look at the last row.
  const b = Buffer.alloc(1),
    bytes = []
  let out = '',
    firstX,
    lastX
  for (let i = 0; i < 4096; i++) {
    if (!files.readAt(fd, b, 0, 1, i)) break
    const c = b[0]
    if (c === 0) break
    if (i === 0 && c === 239) {
      if (
        files.readAt(fd, b, 0, 1, 1) === 1 &&
        b[0] === 187 &&
        files.readAt(fd, b, 0, 1, 2) === 1 &&
        b[0] === 191
      ) {
        i = 2
        continue
      }
      break
    }
    if (!bytes.length && (c === 10 || c === 13) && jcamp) continue
    if (!bytes.length && (c === 32 || c === 9 || c === 34 || c === 39)) continue
    if (!bytes.length && (jcamp ? c !== 35 : c < 65 && c !== 40 && c !== 35)) break
    if (c === 10 || c === 13) {
      let line = Buffer.from(bytes)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
      if (!jcamp) return /^[\s"']*[-+.\d]/.test(line) ? '' : line
      if (/^##(?:XYDATA|DATATABLE|PEAK TABLE|XYPOINTS|END)/i.test(line)) break
      const axisEnd = line.match(/^##(FIRSTX|LASTX)\s*=\s*(\d+(?:\.\d+)?)\s*$/i)
      if (axisEnd) {
        if (axisEnd[1].toUpperCase() === 'FIRSTX') firstX = Number(axisEnd[2])
        else lastX = Number(axisEnd[2])
      }
      if (/^##(?:DATA TYPE|DATATYPE|XUNITS|YUNITS)\s*=/i.test(line)) out += ' ' + line
      bytes.length = 0
      continue
    }
    bytes.push(c)
    if (bytes.length > 1024) break
  }
  if (firstX != null && lastX != null) out += ' ' + firstX + '-' + lastX
  return out
}

function strongest(options) {
  const candidates = new Set(options)
  for (const format of formats)
    if (format.parent && candidates.has(format.name)) candidates.delete(format.parent)
  if (candidates.size === 1) return [...candidates][0]
}
export function identify(path, header = '') {
  const name = basename(path).normalize('NFKC'),
    ext = suffix(name)
  const direct = formats.find((v) => v.ext.includes(ext))
  if (direct) return { tier: 1, type: direct.name, basis: 'format' }
  const declared = axis(basename(name, extname(name)) + ' ' + header)
  const hints = formats.filter((v) => v.stem.test(name) || v.header.test(header)).map((v) => v.name)
  hints.push(...declared)
  if (!hints.length)
    hints.push(...formats.filter((v) => v.fallback?.test(header)).map((v) => v.name))
  const candidate = strongest(hints)
  if (candidate)
    return {
      tier: 2,
      type: candidate,
      basis: declared.length ? 'declared_axis' : header ? 'header_or_name' : 'name',
    }
  return { tier: 3, ask: true }
}
export const needsType = (path) => shared.has(suffix(path))
export function userType(message) {
  const words = message.replace(/[\p{L}\d_./-]*\.[a-z0-9]{1,10}(?![a-z0-9])/giu, ' ')
  if (
    /(?:什么(?:文件|格式|类型|数据|谱)|还是|是否|不确定|可能是|不清楚|不知道|猜[一猜下]|不是|is it|whether|guess)/i.test(
      words,
    )
  )
    return false
  const labels = formats
    .filter((v) => v.stem.test(words) || v.header.test(words))
    .map((v) => v.name)
  return (
    /按[^。，？]{1,40}格式/.test(words) ||
    !!strongest(labels) ||
    /(?:类型(?:是|为)|已知(?:是|为)|横轴(?:为|是)|单位是)[^？?。]+/.test(words)
  )
}

// Don't interrupt ordinary requests about links, files, code or documentation.
// A direct analysis of ambiguous source data gets a local question before inference.
export function needsClarification(message) {
  if (
    /写(?:一段|个)?(?:代码|脚本)|编程|文件名|重命名|超链接|下载|定位文件|list files|write (?:a )?script/i.test(
      message,
    )
  )
    return false
  return /分析|识别|处理|导入|打开|寻峰|找峰|拟合|积分|谱图|谱线|曲线|画图|作图|绘图|测量|比较|计算|解析|读取|导出|属于|类型|哪种|哪个插件|\b(?:analyse|analyze|process|plot|fit|import|classify|identify)\b/i.test(
    message,
  )
}

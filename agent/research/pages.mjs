// Rich documents are for the local editor. The model has no page-read API.
// Keep revision bodies out of contexts, FTS, tool results and status messages.
import { randomUUID } from 'node:crypto'
import { reject, uuid, statement } from './records.mjs'
const nodes = new Set([
  'doc',
  'paragraph',
  'text',
  'blockquote',
  'bulletList',
  'orderedList',
  'listItem',
  'codeBlock',
  'heading',
  'horizontalRule',
  'hardBreak',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'blockMath',
  'inlineMath',
])
const marks = new Set(['bold', 'italic', 'code', 'strike', 'underline'])
function safeNode(n, depth = 0, budget = { left: 60000 }) {
  if (!n || !nodes.has(n.type) || depth > 30 || --budget.left < 0 || !depth !== (n.type === 'doc'))
    reject('不支持此文档结构。')
  const result = { type: n.type }
  const attrs = n.attrs ?? {}
  if (n.type === 'text') {
    if (
      typeof n.text !== 'string' ||
      !n.text ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]|data:[^,]{1,64};base64,|sk-[a-zA-Z0-9_-]{14,}|[A-Za-z0-9+/=_-]{200,}/.test(
        n.text,
      )
    )
      reject('请移除密钥或编码附件，改用本机引用。')
    result.text = n.text
  }
  if (n.type === 'heading')
    result.attrs = { level: [1, 2, 3, 4, 5, 6].includes(attrs.level) ? attrs.level : 2 }
  if (n.type === 'orderedList')
    result.attrs = { start: Number.isSafeInteger(attrs.start) ? attrs.start : 1 }
  if (n.type === 'tableCell' || n.type === 'tableHeader') {
    const { colspan = 1, rowspan = 1, colwidth = null } = attrs
    if (
      ![colspan, rowspan].every((i) => Number.isInteger(i) && i > 0 && i <= 200) ||
      (colwidth !== null &&
        (!Array.isArray(colwidth) ||
          colwidth.length !== colspan ||
          !colwidth.every((w) => Number.isInteger(w) && w >= 0 && w <= 8192)))
    )
      reject()
    result.attrs = { colspan, rowspan, colwidth }
  }
  if (n.type === 'inlineMath' || n.type === 'blockMath') {
    if (
      typeof attrs.latex !== 'string' ||
      attrs.latex.length > 2000 ||
      /\\(?:href|url|includegraphics|html|gdef|def|require)/i.test(attrs.latex)
    )
      reject('不支持该公式。')
    result.attrs = { latex: attrs.latex }
  }
  if (n.marks) {
    if (!Array.isArray(n.marks) || n.marks.length > 8 || !n.marks.every((m) => marks.has(m?.type)))
      reject()
    result.marks = n.marks.map((m) => ({ type: m.type }))
  }
  if (n.content !== undefined) {
    if (!Array.isArray(n.content) || n.type === 'text') reject()
    result.content = n.content.map((c) => safeNode(c, depth + 1, budget))
  }
  return result
}
function references(db, study, links) {
  if (!Array.isArray(links) || links.length > 128) reject()
  return links.map((link) => {
    const { type, id } = link ?? {}
    if (type === 'file') {
      // A user-selected bibliographic reference. No stat, read or capability.
      if (
        typeof link.path !== 'string' ||
        !link.path.trim() ||
        link.path.length > 4096 ||
        /[\x00-\x1f]/.test(link.path)
      )
        reject()
      return { type, path: link.path }
    }
    if (!uuid(id)) reject()
    if (
      type === 'document' &&
      db
        .prepare(
          'SELECT 1 FROM saved_documents d JOIN study_projects s ON s.project=d.project WHERE s.study=? AND d.id=?',
        )
        .get(study, id)
    )
      return { type, id }
    if (
      type === 'note' &&
      db.prepare('SELECT 1 FROM research_notes WHERE study=? AND id=?').get(study, id)
    )
      return { type, id }
    if (
      type === 'page' &&
      db.prepare('SELECT 1 FROM study_pages WHERE study=? AND id=?').get(study, id)
    )
      return { type, id }
    reject('只能引用本课题的记录、页面或已关联工程。')
  })
}
export function getPage(db, study, id, revision) {
  if (!uuid(id)) reject()
  const p = db.prepare('SELECT * FROM study_pages WHERE id=? AND study=?').get(id, study)
  if (!p) reject()
  const v = db
    .prepare('SELECT * FROM page_revisions WHERE page=? AND revision=?')
    .get(id, revision ?? p.revision)
  if (!v) reject()
  return { ...p, ...v, body: JSON.parse(v.body), links: JSON.parse(v.links) }
}
export function savePage(db, study, data, author = 'manual', chat = null) {
  const { parent = null } = data
  const id = data.id ?? randomUUID()
  const current = data.id ? getPage(db, study, id) : undefined
  if (current && (current.archived || current.revision !== data.revision))
    reject('此页已有新版本，草稿仍在，请另存为新页或检查修订。')
  if (parent !== null) {
    if (
      !uuid(parent) ||
      !db
        .prepare('SELECT 1 FROM study_pages WHERE study=? AND id=? AND NOT archived')
        .get(study, parent)
    )
      reject()
    const ancestors = db
      .prepare(
        'WITH RECURSIVE up(id,parent) AS (SELECT id,parent FROM study_pages WHERE id=? UNION SELECT p.id,p.parent FROM study_pages p JOIN up ON p.id=up.parent) SELECT id FROM up',
      )
      .all(parent)
    if (ancestors.some((p) => p.id === id) || ancestors.length > 48)
      reject('不能把页面放到自己的子页面中，或超过目录层级。')
  }
  const title = statement(data.title, 150)
  const body = JSON.stringify(safeNode(data.body))
  if (Buffer.byteLength(body) > 2000000) reject('单页超过 2 MB，请拆分成子页面。')
  const links = JSON.stringify(references(db, study, data.links ?? []))
  const rev = (current?.revision || 0) + 1
  const now = Date.now()
  db.prepare(
    'INSERT INTO study_pages(id,study,parent,revision,title,updated) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET parent=excluded.parent,revision=excluded.revision,title=excluded.title,updated=excluded.updated',
  ).run(id, study, parent, rev, title, now)
  db.prepare('INSERT INTO page_revisions VALUES(?,?,?,?,?,?,?,?)').run(
    id,
    rev,
    title,
    body,
    links,
    author,
    chat,
    now,
  )
  return { id, revision: rev }
}
export function pageView(db, study, id, revision) {
  const page = getPage(db, study, id, revision)
  const history = db
    .prepare(
      'SELECT revision,title,author,chat,created FROM page_revisions WHERE page=? ORDER BY revision DESC',
    )
    .all(id)
  const mentions = db.prepare('SELECT note,revision FROM page_mentions WHERE page=?').all(id)
  return { page, history, mentions }
}

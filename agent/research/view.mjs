// A study is deliberately absent from the access predicate. Membership only
// groups the researcher's local conversations, never another agent's inputs.
import {
  chatKey,
  projectKey,
  enabled,
  live,
  statement,
  references,
  kinds,
  uuid,
} from './records.mjs'
import { board, validity } from './evidence.mjs'

const access = `WITH allowed AS (
  SELECT id, 'own' AS mode, '' AS excerpt, 0 AS expires, 4 AS priority FROM research_notes
    WHERE chat=:chat AND audience=:audience AND (study IS NULL OR study=:study)
  UNION ALL
  SELECT note,mode,excerpt,expires,CASE mode WHEN 'read' THEN 3 WHEN 'cite' THEN 2 ELSE 1 END
    FROM research_grants WHERE target IN (:conversation,:project) AND audience=:audience
    AND (expires=0 OR expires>:now)
), visible AS (
  SELECT id,mode,excerpt,expires,max(priority) AS permission FROM allowed GROUP BY id
)
SELECT n.id,n.kind,n.source,n.status,n.stamp,n.created,v.mode,v.expires,
  CASE v.mode WHEN 'discover' THEN '' WHEN 'cite' THEN v.excerpt ELSE n.text END AS body
  FROM visible v JOIN research_notes n ON n.id=v.id
  LEFT JOIN research_sessions s ON s.chat=n.chat LEFT JOIN studies t ON t.id=n.study
  LEFT JOIN studies ownerStudy ON ownerStudy.id=s.study
  WHERE coalesce(ownerStudy.archived,0)=0 AND coalesce(t.archived,0)=0 AND coalesce(s.phase,'active')='active' AND coalesce(s.enabled,1)=1
  AND (v.mode='own' OR n.status IN ('active','confirmed'))`

export function expiration(db, s) {
  const row = db
    .prepare(
      `SELECT min(expires) AS expiry FROM research_grants
    WHERE target IN (?,?) AND audience=? AND expires>?`,
    )
    .get(chatKey(s.chat), s.projectId ? projectKey(s.projectId) : '', s.audience, Date.now())
  return row.expiry
}
export function checkBases(db, open, id) {
  const rows = db
    .prepare(
      `WITH RECURSIVE bases(id) AS (
    SELECT base FROM research_refs WHERE note=? UNION
    SELECT r.base FROM research_refs r JOIN bases b ON b.id=r.note
  ) SELECT n.stamp,n.status,coalesce(t.archived,0) AS archived FROM research_notes n
      JOIN bases b ON b.id=n.id LEFT JOIN studies t ON t.id=n.study`,
    )
    .all(id)
  for (const r of rows) {
    if (!live(r.status) || r.archived) return 'review'
    if (r.stamp) {
      const state = validity(db, open, r.stamp)
      if (state !== 'current') return state
    }
  }
}
export function visible(
  db,
  s,
  state,
  { id, kind, query = '', offset = 0, limit = 12, overview = false, incoming = false } = {},
) {
  if (!enabled(s) || !s.audience || (id !== undefined && !uuid(id))) return []
  const params = {
    chat: s.chat,
    study: s.study ?? null,
    audience: s.audience,
    conversation: chatKey(s.chat),
    project: s.projectId ? projectKey(s.projectId) : '',
    now: Date.now(),
    limit,
    offset,
  }
  let sql = access
  if (incoming) sql += " AND v.mode<>'own'"
  if (id) {
    sql += ' AND n.id=:id'
    params.id = id
  }
  if (kind) {
    sql += ' AND n.kind=:kind'
    params.kind = kind
  }
  // Discovery may never become a substring oracle on the underlying text.
  if (query) {
    sql += ` AND n.status IN ('active','pending','confirmed') AND v.mode<>'discover'
      AND instr(lower(CASE v.mode WHEN 'cite' THEN v.excerpt ELSE n.text END),lower(:query))>0`
    params.query = query
  }
  sql += overview
    ? ` AND n.status NOT IN ('withdrawn','superseded','rejected')
    ORDER BY row_number() OVER (
        PARTITION BY n.kind, n.status='review' ORDER BY n.created DESC,n.rowid DESC
      ),CASE n.kind WHEN 'constraint' THEN 0 WHEN 'purpose' THEN 1 WHEN 'task' THEN 2
      WHEN 'identity' THEN 3 WHEN 'condition' THEN 4 WHEN 'question' THEN 5 ELSE 6 END,
      n.created DESC,n.rowid DESC`
    : ' ORDER BY n.created DESC,n.rowid DESC'
  const rows = db.prepare(sql + ' LIMIT :limit OFFSET :offset').all(params)
  const open = board(state)
  return rows
    .map((row) => {
      const { id, kind, source, status, mode } = row
      if (mode === 'discover') return { id, kind, access: mode }
      const item = { id, kind, source, status }
      if (mode !== 'own') item.access = mode
      const bases = references(db, id)
      if (bases.length && mode === 'own') item.refs = bases
      if (live(status)) {
        const why = row.stamp
          ? validity(db, open, row.stamp)
          : bases.length
            ? checkBases(db, open, id)
            : null
        if (why && why !== 'current') item.validity = why
        else {
          try {
            item.text = statement(row.body)
          } catch {
            item.validity = 'unavailable'
          }
        }
      }
      return item
    })
    .filter((row) => !query || !!row.text)
}

export const restricted = (item) => !!item.access || (item.kind === 'field' && !!item.text)
export function overview(db, s, state) {
  if (!enabled(s)) return { phase: s.archived ? 'archived' : s.enabled ? s.phase : 'disabled' }
  const result = {}
  let space = 3800
  const rows = visible(db, s, state, { overview: true, limit: 33 })
  for (const item of rows) {
    const bucket =
      item.validity || item.status === 'review'
        ? 'review'
        : item.kind === 'constraint' && item.status !== 'pending'
          ? 'constraints'
          : ['field', 'evidence', 'plugin'].includes(item.kind)
            ? 'evidence'
            : 'research'
    // A field can be discovered as a reference. Its scalar is returned only
    // by an authorized explicit read, never in every prompt.
    if (item.kind === 'field') delete item.text
    const size = JSON.stringify(item).length
    if (size > space || (result[bucket]?.length ?? 0) >= (bucket === 'research' ? 9 : 5)) {
      result.more = true
      continue
    }
    space -= size
    ;(result[bucket] ??= []).push(item)
  }
  return result
}
export const categories = [...kinds, 'plugin', 'field']

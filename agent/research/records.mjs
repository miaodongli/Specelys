// Only the library opens the private SQLite file. These routines run inside
// its transaction. No project path, credential, plugin payload or chat log.
import { createHash, randomUUID } from 'node:crypto'
import { checkText } from '../contract.mjs'
import { PublicError } from '../providers.mjs'

export const schema = `
CREATE TABLE IF NOT EXISTS research_usage(
  chat TEXT PRIMARY KEY REFERENCES chats(id), audience TEXT NOT NULL, reports INTEGER NOT NULL,
  input INTEGER NOT NULL, cached INTEGER NOT NULL, output INTEGER NOT NULL, tools INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sample_checks(doc TEXT, sample TEXT, revision INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(doc,sample));
CREATE TABLE IF NOT EXISTS studies(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS research_sessions(
  chat TEXT PRIMARY KEY REFERENCES chats(id), study TEXT REFERENCES studies(id),
  phase TEXT NOT NULL DEFAULT 'active', epoch INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS session_study ON research_sessions(study);
CREATE TABLE IF NOT EXISTS research_notes(
  id TEXT PRIMARY KEY, chat TEXT REFERENCES chats(id), audience TEXT NOT NULL,
  study TEXT REFERENCES studies(id), kind TEXT NOT NULL, source TEXT NOT NULL,
  status TEXT NOT NULL, text TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
  previous TEXT, stamp TEXT, created INTEGER NOT NULL, origin TEXT
);
CREATE INDEX IF NOT EXISTS notes_owner ON research_notes(chat, audience, created DESC);
CREATE UNIQUE INDEX IF NOT EXISTS note_stamp ON research_notes(chat, audience, stamp) WHERE stamp IS NOT NULL;
CREATE TABLE IF NOT EXISTS research_refs(
  note TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  base TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  PRIMARY KEY(note,base)
);
CREATE INDEX IF NOT EXISTS research_base ON research_refs(base);
-- Exposure tracks possible reuse without asserting a scientific dependency.
CREATE TABLE IF NOT EXISTS research_exposure(
  note TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  base TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  PRIMARY KEY(note,base)
);
CREATE INDEX IF NOT EXISTS exposure_base ON research_exposure(base);
CREATE TABLE IF NOT EXISTS study_suggestions(
  chat TEXT NOT NULL REFERENCES chats(id), audience TEXT NOT NULL,
  note TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  PRIMARY KEY(chat,audience,note)
);
CREATE TABLE IF NOT EXISTS research_grants(
  note TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE,
  target TEXT NOT NULL, audience TEXT NOT NULL, mode TEXT NOT NULL,
  excerpt TEXT NOT NULL, expires INTEGER NOT NULL,
  PRIMARY KEY(note,target,audience)
);
CREATE INDEX IF NOT EXISTS grant_target ON research_grants(target, audience);
`
export const kinds = [
  'purpose',
  'task',
  'constraint',
  'identity',
  'condition',
  'hypothesis',
  'inference',
  'evidence',
  'counter',
  'decision',
  'failure',
  'question',
  'relation',
]
export const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const audienceFor = ({ provider, model }, identity) =>
  identity ? digest([provider, model || '', identity]) : ''
export const reject = (message = '研究记录不可用或已更新，请刷新后重试。') => {
  throw new PublicError(message)
}
export const uuid = (x) =>
  typeof x === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)
export const live = (status) => ['active', 'pending', 'confirmed'].includes(status)

// Short statements only. Run on ingress and again on retrieval (including
// legacy rows). Free text is never a transport for an artifact or a table.
export function statement(value, limit = 480) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    /[\x00-\x1f\x7f]|[A-Za-z0-9+/=_-]{72,}|(?:[-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[\s,;|，、]+){5,}[-+]?\d|(?:##(?:XYDATA|TITLE|JCAMP|DATATABLE)\s*=|VAMAS Surface Chemical)|(?:^|\s)(?:\/[^\s/]+\/|\\\\)/i.test(
      value,
    )
  )
    reject('仅允许简短的研究陈述。请移除路径、编码、原始表头和数据序列。')
  return checkText(value)
}
export function sessionState(db, chat) {
  return (
    db
      .prepare(
        `SELECT s.*,coalesce(t.archived,0) AS archived
    FROM research_sessions s LEFT JOIN studies t ON t.id=s.study WHERE chat=?`,
      )
      .get(chat) ?? { chat, study: null, phase: 'active', enabled: 1, epoch: 0, archived: 0 }
  )
}
export const enabled = (s) => !!s.enabled && s.phase === 'active' && !s.archived
export function ensure(db, chat) {
  db.prepare('INSERT OR IGNORE INTO research_sessions(chat) VALUES(?)').run(chat)
}
export function invalidate(db, chats) {
  const bump = db.prepare('UPDATE research_sessions SET epoch=epoch+1 WHERE chat=?')
  const forget = db.prepare('DELETE FROM contexts WHERE chat=?')
  for (const id of new Set(chats)) {
    if (!id) continue
    ensure(db, id)
    bump.run(id)
    forget.run(id)
    db.prepare('DELETE FROM research_usage WHERE chat=?').run(id)
  }
}
export const chatKey = (id) => 'c:' + id
export const projectKey = (id) => 'p:' + id
export function recipients(db, target) {
  if (target.startsWith('c:')) return [target.slice(2)]
  return db
    .prepare('SELECT id FROM chats WHERE projectId=?')
    .all(target.slice(2))
    .map((x) => x.id)
}
export function readers(db, id) {
  return db
    .prepare('SELECT DISTINCT target FROM research_grants WHERE note=?')
    .all(id)
    .flatMap((g) => recipients(db, g.target))
}
export const noteById = (db, id) =>
  uuid(id) && db.prepare('SELECT * FROM research_notes WHERE id=?').get(id)
export const references = (db, id) =>
  db
    .prepare('SELECT base FROM research_refs WHERE note=?')
    .all(id)
    .map((x) => x.base)

export function insertNote(
  db,
  scope,
  { kind, source, text, status, previous = null, refs = [], stamp = null, origin = null },
) {
  if (!scope.audience || (!kinds.includes(kind) && !['plugin', 'field'].includes(kind))) reject()
  const id = randomUUID()
  db.prepare(
    `INSERT INTO research_notes(id,chat,audience,study,kind,source,status,text,previous,stamp,created,origin)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    scope.chat,
    scope.audience,
    scope.study,
    kind,
    source,
    status,
    statement(text),
    previous,
    stamp,
    Date.now(),
    origin,
  )
  const link = db.prepare('INSERT INTO research_refs VALUES(?,?)')
  for (const base of new Set(refs)) link.run(id, base)
  return id
}

// Dependency edges only point to existing records. A correction never moves a
// grant to the new text. Transitive conclusions remain reviewable by the user.
export function retire(db, note, status, reason = '') {
  const affected = new Set([note.chat, ...readers(db, note.id)].filter(Boolean))
  db.prepare('UPDATE research_notes SET status=?,reason=? WHERE id=?').run(status, reason, note.id)
  const children = db
    .prepare(
      `WITH RECURSIVE downstream(id) AS (
    SELECT ? UNION
    SELECT r.note FROM research_refs r JOIN downstream d ON r.base=d.id UNION
    SELECT x.note FROM research_exposure x JOIN downstream d ON x.base=d.id
  ) SELECT n.id,n.chat,n.status FROM research_notes n JOIN downstream d ON d.id=n.id`,
    )
    .all(note.id)
  const update = db.prepare("UPDATE research_notes SET status='review' WHERE id=?")
  const revoke = db.prepare('DELETE FROM research_grants WHERE note=?')
  revoke.run(note.id)
  for (const row of children) {
    if (row.id === note.id || !live(row.status)) continue
    update.run(row.id)
    if (row.chat) affected.add(row.chat)
    for (const id of readers(db, row.id)) affected.add(id)
    revoke.run(row.id)
  }
  return affected
}

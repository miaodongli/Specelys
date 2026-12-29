// Local library commands. Agent commands use the same mutation functions, via
// a separate, smaller allowlist. Neither a study nor its links imply access.
import { randomUUID } from 'node:crypto'
import {
  audienceFor,
  ensure,
  enabled,
  insertNote,
  invalidate,
  kinds,
  noteById,
  readers,
  references,
  reject,
  sessionState,
  statement,
  uuid,
} from './records.mjs'
import { manualStatus, manualScope, manageNote } from './manage.mjs'
import { getPage, pageView, savePage } from './pages.mjs'
import { board, validity } from './evidence.mjs'
import { checkBases } from './view.mjs'

export function audit(db, study, subject, op, actor = 'manual', chat = null) {
  db.prepare(
    'INSERT INTO study_changes(study,subject,operation,actor,at,chat) VALUES(?,?,?,?,?,?)',
  ).run(study, subject, op, actor, Date.now(), chat)
}
export function createStudy(db, name) {
  const id = randomUUID()
  db.prepare('INSERT INTO studies(id,name) VALUES(?,?)').run(id, statement(name, 100))
  return id
}
function studyById(db, id) {
  const study = uuid(id) && db.prepare('SELECT * FROM studies WHERE id=?').get(id)
  if (!study) reject('找不到此课题。')
  return study
}
export function selectStudy(db, study, chat) {
  if (!uuid(chat) || !db.prepare('SELECT 1 FROM chats WHERE id=?').get(chat)) reject()
  if (study && studyById(db, study).archived) reject()
  ensure(db, chat)
  if (study) db.prepare('INSERT OR IGNORE INTO study_chats VALUES(?,?)').run(study, chat)
  db.prepare('UPDATE research_sessions SET study=? WHERE chat=?').run(study, chat)
}
function index(db, data, audience) {
  const { study, chat, query = '', state } = data
  const studies = db.prepare('SELECT * FROM studies ORDER BY rowid DESC').all()
  const result = {
    studies,
    current: uuid(chat) ? sessionState(db, chat).study : null,
    connected: !!audience,
    projects: [],
    chats: [],
    pages: [],
    documents: [],
    notes: [],
    changes: [],
  }
  if (!study) return result
  studyById(db, study)
  if (typeof query !== 'string' || query.length > 160) reject()
  result.projects = db
    .prepare('SELECT project FROM study_projects WHERE study=?')
    .all(study)
    .map((p) => p.project)
  result.chats = db
    .prepare('SELECT chat FROM study_chats WHERE study=?')
    .all(study)
    .map((c) => c.chat)
  result.documents = db
    .prepare(
      'SELECT d.id,d.project,d.path,d.plugin FROM saved_documents d JOIN study_projects s ON s.project=d.project WHERE s.study=? ORDER BY updated DESC',
    )
    .all(study)
  result.pages = db
    .prepare(
      `SELECT p.*,r.author,r.chat FROM study_pages p JOIN page_revisions r ON r.page=p.id AND r.revision=p.revision
    WHERE p.study=? AND (?='' OR instr(lower(p.title),lower(?)) OR instr(lower(r.body),lower(?))) ORDER BY p.updated DESC,p.rowid DESC`,
    )
    .all(study, query, query, query)
  result.changes = db
    .prepare('SELECT * FROM study_changes WHERE study=? ORDER BY id DESC LIMIT 300')
    .all(study)
  const links = db.prepare('SELECT page,revision FROM page_mentions WHERE note=?')
  const grants = db.prepare(
    'SELECT rowid AS id,target,mode,expires,excerpt,audience FROM research_grants WHERE note=?',
  )
  const open = board(state)
  result.notes = db
    .prepare(
      `SELECT * FROM research_notes WHERE study=? AND instr(lower(text),lower(?)) ORDER BY created DESC,rowid DESC`,
    )
    .all(study, query)
    .map(({ audience: owner, stamp, origin, ...n }) => ({
      ...n,
      local: owner === 'local',
      current: audience === owner,
      refs: references(db, n.id),
      pages: links.all(n.id),
      validity: stamp ? validity(db, open, stamp) : checkBases(db, open, n.id),
      grants: grants
        .all(n.id)
        .map(({ audience: target, ...g }) => ({ ...g, current: target === audience })),
    }))
  return result
}
function linkNote(db, study, id, pages = []) {
  if (!Array.isArray(pages) || pages.length > 24) reject()
  for (const page of pages) {
    const current = getPage(db, study, page)
    db.prepare('INSERT INTO page_mentions VALUES(?,?,?)').run(id, page, current.revision)
  }
}
export function archiveStudy(db, study, archived, affected) {
  if (typeof archived !== 'boolean') reject()
  if (!db.prepare('UPDATE studies SET archived=? WHERE id=?').run(Number(archived), study).changes)
    reject()
  const chats = db.prepare('SELECT chat FROM research_sessions WHERE study=?').all(study)
  for (const { chat } of chats) affected.add(chat)
  for (const { chat, id } of db
    .prepare(
      'SELECT chat,id FROM research_notes WHERE study=? OR chat IN (SELECT chat FROM research_sessions WHERE study=?)',
    )
    .all(study, study)) {
    if (chat) affected.add(chat)
    for (const reader of readers(db, id)) affected.add(reader)
  }
}
export function space(db, data, identity) {
  const { study, op, chat, project } = data
  const audience = audienceFor(data, identity)
  if (op === 'list') return index(db, data, audience)
  if (op === 'createStudy') {
    const id = createStudy(db, data.name)
    audit(db, id, id, op)
    return { id, retire: [] }
  }
  const owner = studyById(db, study)
  if (op === 'page') return pageView(db, study, data.id, data.revision)
  if (owner.archived && !['archiveStudy', 'revoke'].includes(op)) reject('课题已归档，请先恢复。')
  const affected = new Set()
  let result = {}
  switch (op) {
    case 'renameStudy':
      db.prepare('UPDATE studies SET name=? WHERE id=?').run(statement(data.name, 100), study)
      break
    case 'archiveStudy':
      archiveStudy(db, study, data.archived, affected)
      break
    case 'linkProject':
    case 'linkChat': {
      const isChat = op === 'linkChat'
      const target = isChat ? chat : project
      if (
        !uuid(target) ||
        typeof data.linked !== 'boolean' ||
        !db
          .prepare(
            isChat ? 'SELECT id FROM chats WHERE id=?' : 'SELECT id FROM projects WHERE id=?',
          )
          .get(target)
      )
        reject()
      if (data.linked)
        db.prepare(
          isChat
            ? 'INSERT OR IGNORE INTO study_chats VALUES(?,?)'
            : 'INSERT OR IGNORE INTO study_projects VALUES(?,?)',
        ).run(study, target)
      else {
        if (isChat && sessionState(db, chat).study === study) selectStudy(db, null, chat)
        db.prepare(
          isChat
            ? 'DELETE FROM study_chats WHERE study=? AND chat=?'
            : 'DELETE FROM study_projects WHERE study=? AND project=?',
        ).run(study, target)
      }
      break
    }
    case 'selectStudy': {
      const prior = sessionState(db, chat)
      if (prior.study === study) return { retire: [] }
      selectStudy(db, study, chat)
      if (prior.archived) affected.add(chat)
      break
    }
    case 'savePage':
      result = savePage(db, study, data)
      break
    case 'archivePage': {
      const page = getPage(db, study, data.id)
      if (page.revision !== data.revision || typeof data.archived !== 'boolean') reject()
      db.prepare('UPDATE study_pages SET archived=? WHERE id=?').run(Number(data.archived), page.id)
      break
    }
    case 'add': {
      const { kind, text, refs = [] } = data
      if (
        (!kinds.includes(kind) && kind !== 'field') ||
        !Array.isArray(refs) ||
        refs.length > 24 ||
        refs.some((id) => noteById(db, id)?.study !== study)
      )
        reject()
      const id = insertNote(db, manualScope({ chat: null, study }, kind, true, text), {
        kind,
        text,
        source: 'manual',
        status: manualStatus(kind),
        refs,
      })
      linkNote(db, study, id, data.pages)
      result = { id }
      break
    }
    case 'grant':
    case 'revoke':
    case 'confirm':
    case 'reject':
    case 'review':
    case 'correct':
    case 'withdraw': {
      const n = noteById(db, data.id)
      if (!n || n.study !== study) reject()
      const scope = n.chat ? sessionState(db, n.chat) : { chat: null, enabled: 1, phase: 'active' }
      if (
        op === 'grant' &&
        (!audience || !enabled(scope) || !data.provider || typeof data.model !== 'string')
      )
        reject()
      const id = manageNote(db, { ...scope, study, audience }, data, affected)
      if (id) {
        linkNote(db, study, id, data.pages)
        result = { id }
      }
      break
    }
    default:
      reject()
  }
  audit(db, study, result.id || data.id || chat || project || study, op)
  invalidate(db, affected)
  return { ...result, retire: [...affected] }
}

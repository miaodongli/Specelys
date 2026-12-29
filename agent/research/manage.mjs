// Local researcher controls only. No tool forwards a model-supplied action
// into this module. Shared records stay at their source, even when cited.
import { randomUUID } from 'node:crypto'
import {
  audienceFor,
  chatKey,
  digest,
  enabled,
  ensure,
  insertNote,
  invalidate,
  kinds,
  live,
  noteById,
  projectKey,
  readers,
  recipients,
  references,
  reject,
  retire,
  sessionState,
  statement,
  uuid,
} from './records.mjs'
import { board, validity } from './evidence.mjs'
import { checkBases, visible } from './view.mjs'

function describe(db, chat, s, state) {
  const open = board(state)
  const origins = new Map()
  for (const [index, m] of chat.messages.entries()) {
    if (m.role === 'you') origins.set(digest(m.text.trim()), index)
  }
  const grants = db.prepare(
    'SELECT rowid AS id,target,mode,excerpt,expires,audience FROM research_grants WHERE note=?',
  )
  const entries = db
    .prepare('SELECT * FROM research_notes WHERE chat=? ORDER BY created DESC,rowid DESC')
    .all(chat.id)
    .map(({ audience, stamp, origin, ...n }) => {
      const bases = references(db, n.id)
      const status = stamp
        ? validity(db, open, stamp)
        : bases.length
          ? checkBases(db, open, n.id)
          : undefined
      return {
        ...n,
        current: audience === s.audience,
        local: audience === 'local',
        refs: bases,
        validity: status,
        at: origins.get(origin),
        grants: grants
          .all(n.id)
          .map(({ audience, ...g }) => ({ ...g, current: audience === s.audience })),
      }
    })
  const studies = db.prepare('SELECT * FROM studies ORDER BY rowid DESC').all()
  const members = db.prepare(
    `SELECT c.id,c.title,c.projectId FROM chats c JOIN research_sessions r ON c.id=r.chat WHERE r.study=?`,
  )
  const received =
    enabled(s) && s.audience ? visible(db, s, state, { limit: 500, incoming: true }) : []
  const permitted = new Set(received.map((n) => n.id))
  const suggestions = db
    .prepare(
      `SELECT q.note,s.study FROM study_suggestions q JOIN research_notes n ON n.id=q.note
      LEFT JOIN research_sessions s ON s.chat=n.chat WHERE q.chat=? AND q.audience=?`,
    )
    .all(s.chat, s.audience)
    .filter((x) => permitted.has(x.note) && (!x.study || x.study !== s.study))
  const { audience, ...info } = s
  const usage = db
    .prepare(
      'SELECT reports,input,cached,output,tools FROM research_usage WHERE chat=? AND audience=?',
    )
    .get(s.chat, audience)
  return {
    session: info,
    usage,
    connected: !!audience,
    entries,
    received,
    suggestions,
    studies: studies.map((t) => ({ ...t, members: members.all(t.id) })),
  }
}

function targetKey(db, target) {
  if (uuid(target?.chat) && db.prepare('SELECT id FROM chats WHERE id=?').get(target.chat))
    return chatKey(target.chat)
  if (uuid(target?.project) && db.prepare('SELECT id FROM projects WHERE id=?').get(target.project))
    return projectKey(target.project)
  reject()
}
function addReaders(db, chat, affected) {
  affected.add(chat)
  for (const row of db
    .prepare(
      'SELECT DISTINCT g.target FROM research_notes n JOIN research_grants g ON g.note=n.id WHERE n.chat=?',
    )
    .all(chat))
    for (const id of recipients(db, row.target)) affected.add(id)
}
export const manualStatus = (kind) =>
  ['hypothesis', 'inference', 'relation', 'question'].includes(kind) ? 'pending' : 'active'
export function manualScope(s, kind, localOnly, text) {
  if (kind === 'field') {
    // One researcher-entered scalar. No automatic promotion of a plugin
    // receipt and no disclosure until a separate, explicit field grant.
    const scalar =
      /^[\p{L}_][\p{L}\p{N} _().-]{0,47}\s*=\s*([-+−]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?)\s*(?:[%°μ/·\p{L}][%°μ/·\p{L}\p{N}⁻^.-]{0,19})?$/u.exec(
        statement(text, 110),
      )
    if (!scalar || !Number.isFinite(Number(scalar[1].replace('−', '-'))))
      reject('只录入一个派生量，请使用“名称 = 数值 单位”。')
  }
  return kind === 'field' || localOnly ? { ...s, audience: 'local' } : s
}

export function manageNote(db, s, data, affected) {
  const n = noteById(db, data.id)
  if (!n || n.chat !== s.chat || (!n.chat && n.study !== s.study) || data.expected !== n.status)
    reject()
  if (data.op === 'grant') {
    if (
      !s.audience ||
      !enabled(s) ||
      !['active', 'confirmed'].includes(n.status) ||
      !['discover', 'cite', 'read'].includes(data.mode)
    )
      reject()
    const target = targetKey(db, data.target)
    let excerpt = ''
    if (data.mode === 'cite') {
      excerpt = statement(data.excerpt, 200)
      if (!n.text.includes(excerpt)) reject('引用只能选取该条记录的连续原文。')
    }
    const expires = data.expires ?? 0
    if (!Number.isSafeInteger(expires) || (expires !== 0 && expires <= Date.now())) reject()
    db.prepare(
      `INSERT INTO research_grants VALUES(?,?,?,?,?,?)
      ON CONFLICT(note,target,audience) DO UPDATE SET mode=excluded.mode,excerpt=excluded.excerpt,expires=excluded.expires`,
    ).run(n.id, target, s.audience, data.mode, excerpt, expires)
    for (const id of recipients(db, target)) affected.add(id)
    return
  }
  if (data.op === 'revoke') {
    if (!Number.isSafeInteger(data.grant)) reject()
    const row = db
      .prepare('DELETE FROM research_grants WHERE note=? AND rowid=? RETURNING target')
      .get(n.id, data.grant)
    if (!row) reject()
    for (const id of recipients(db, row.target)) affected.add(id)
    return
  }
  if (data.op === 'confirm') {
    if (!live(n.status) || n.stamp || checkBases(db, board(data.state), n.id)) reject()
    db.prepare("UPDATE research_notes SET status='confirmed' WHERE id=?").run(n.id)
    for (const id of readers(db, n.id)) affected.add(id)
    return
  }
  const status = {
    correct: 'superseded',
    reject: 'rejected',
    withdraw: 'withdrawn',
    review: 'review',
    delete: 'withdrawn',
  }
  if (!Object.hasOwn(status, data.op)) reject()
  if (data.op !== 'delete' && ['superseded', 'withdrawn'].includes(n.status)) reject()
  const reason = data.reason ? statement(data.reason) : ''
  for (const id of retire(db, n, status[data.op], reason)) affected.add(id)
  if (data.op === 'correct') {
    if (n.stamp) reject()
    return insertNote(
      db,
      manualScope({ ...s, study: n.study }, n.kind, n.audience === 'local', data.text),
      {
        kind: n.kind,
        source: 'manual',
        status: manualStatus(n.kind),
        text: data.text,
        previous: n.id,
      },
    )
  }
  if (data.op === 'delete') db.prepare('DELETE FROM research_notes WHERE id=?').run(n.id)
}

export function manage(db, chat, data, identity) {
  const audience = audienceFor(data, identity)
  const state = () => ({ ...sessionState(db, chat.id), audience, projectId: chat.projectId })
  const s = state()
  const affected = new Set()
  if (data.op !== 'view') {
    if (s.epoch !== data.epoch) reject()
    ensure(db, chat.id)
    // A local edit is not a revocation. The next turn sees additions in the
    // normal overview. Removing access still interrupts every affected lease.
    switch (data.op) {
      case 'dismiss': {
        if (!uuid(data.note)) reject()
        db.prepare('DELETE FROM study_suggestions WHERE chat=? AND audience=? AND note=?').run(
          s.chat,
          s.audience,
          data.note,
        )
        break
      }
      case 'createStudy':
      case 'link': {
        let study = data.study ?? null
        if (data.op === 'createStudy') {
          study = randomUUID()
          db.prepare('INSERT INTO studies(id,name) VALUES(?,?)').run(
            study,
            statement(data.name, 100),
          )
        }
        if (
          study !== null &&
          (!uuid(study) || !db.prepare('SELECT 1 FROM studies WHERE id=?').get(study))
        )
          reject()
        if (s.archived) addReaders(db, chat.id, affected)
        db.prepare('UPDATE research_sessions SET study=? WHERE chat=?').run(study, chat.id)
        if (study) db.prepare('INSERT OR IGNORE INTO study_chats VALUES(?,?)').run(study, chat.id)
        if (state().archived) addReaders(db, chat.id, affected)
        break
      }
      case 'archiveStudy': {
        if (!uuid(data.study) || typeof data.archived !== 'boolean') reject()
        if (
          !db
            .prepare('UPDATE studies SET archived=? WHERE id=?')
            .run(Number(data.archived), data.study).changes
        )
          reject()
        for (const { chat: id } of db
          .prepare(
            'SELECT chat FROM research_sessions WHERE study=? UNION SELECT chat FROM research_notes WHERE study=?',
          )
          .all(data.study, data.study))
          if (id) addReaders(db, id, affected)
        for (const n of db
          .prepare('SELECT id FROM research_notes WHERE study=? AND chat IS NULL')
          .all(data.study))
          for (const id of readers(db, n.id)) affected.add(id)
        break
      }
      case 'move': {
        if (
          chat.projectId ||
          !uuid(data.projectIdNext) ||
          !db.prepare('SELECT id FROM projects WHERE id=?').get(data.projectIdNext)
        )
          reject()
        // Revoke incoming and outgoing references before changing the workspace.
        addReaders(db, chat.id, affected)
        db.prepare(
          'DELETE FROM research_grants WHERE target=? OR note IN (SELECT id FROM research_notes WHERE chat=?)',
        ).run(chatKey(chat.id), chat.id)
        chat.projectId = data.projectIdNext
        db.prepare('UPDATE chats SET projectId=? WHERE id=?').run(chat.projectId, chat.id)
        break
      }
      case 'phase': {
        if (!['active', 'paused', 'ended', 'archived'].includes(data.phase)) reject()
        db.prepare('UPDATE research_sessions SET phase=? WHERE chat=?').run(data.phase, chat.id)
        addReaders(db, chat.id, affected)
        break
      }
      case 'enable': {
        if (typeof data.enabled !== 'boolean') reject()
        db.prepare('UPDATE research_sessions SET enabled=? WHERE chat=?').run(
          Number(data.enabled),
          chat.id,
        )
        addReaders(db, chat.id, affected)
        break
      }
      case 'forget':
        db.prepare('DELETE FROM window_turns WHERE chat=?').run(chat.id)
        db.prepare('DELETE FROM window_folds WHERE chat=?').run(chat.id)
        db.prepare('DELETE FROM window_runs WHERE chat=?').run(chat.id)
        db.prepare('DELETE FROM window_identities WHERE chat=?').run(chat.id)
        db.prepare('DELETE FROM window_access WHERE chat=?').run(chat.id)
        affected.add(chat.id)
        break
      case 'add': {
        if (!kinds.includes(data.kind) && data.kind !== 'field') reject()
        insertNote(db, manualScope(s, data.kind, data.localOnly === true, data.text), {
          kind: data.kind,
          source: 'manual',
          text: data.text,
          status: manualStatus(data.kind),
        })
        break
      }
      default:
        manageNote(db, s, data, affected)
    }
    invalidate(db, affected)
  }
  return { ...describe(db, chat, state(), data.state), retire: [...affected] }
}

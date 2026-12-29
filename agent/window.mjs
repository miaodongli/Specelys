// Conversation-owned, host-committed history. Display messages, old contexts,
// provider reasoning and raw tool items are never sources for this journal.
import { randomUUID } from 'node:crypto'
import { budgetSchema, projectHistory } from './window-budget.mjs'
import { defaultWindow } from './capacity.mjs'
import { visible } from './research/view.mjs'
import { digest, enabled, reject, statement } from './research/records.mjs'
import { checkText } from './contract.mjs'

export const windowSchema =
  budgetSchema +
  `
CREATE TABLE IF NOT EXISTS window_access(
 chat TEXT PRIMARY KEY REFERENCES chats(id), project TEXT NOT NULL, stream TEXT NOT NULL,
 provider TEXT NOT NULL, model TEXT NOT NULL, account TEXT
);
CREATE TABLE IF NOT EXISTS window_identities(
 chat TEXT NOT NULL REFERENCES chats(id),stream TEXT NOT NULL,provider TEXT NOT NULL,
 account TEXT NOT NULL,PRIMARY KEY(chat,stream,provider)
);
CREATE TABLE IF NOT EXISTS window_turns(
 seq INTEGER PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), stream TEXT NOT NULL,
 audience TEXT, epoch INTEGER, board TEXT, pair TEXT NOT NULL,
 task TEXT, tokens INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS window_legacy(
 seq INTEGER PRIMARY KEY REFERENCES window_turns(seq) ON DELETE CASCADE,
 receipt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS window_recent ON window_turns(chat,stream,seq DESC);
`

export function safePair({ prompts, answer }) {
  try {
    if (!Array.isArray(prompts) || !prompts.length || typeof answer !== 'string' || !answer.trim())
      return false
    for (const text of prompts) checkText(text)
    for (let i = 0; i < answer.length; i += 2200) checkText(answer.slice(i, i + 2400))
    return true
  } catch {
    return false
  }
}

// Old rows did not record which field or note was actually consulted.
// Freeze eligibility inside the upgrade transaction. Later deletion of notes,
// grant expiry or a coincidentally matching canvas cannot widen that decision.
// Read only the host journal. Local message bubbles corroborate the anchor,
// never supply either the text or the operation history.
export function indexLegacyWindows(db) {
  db.exec(`INSERT OR IGNORE INTO window_identities
    SELECT chat,stream,provider,account FROM window_access WHERE account IS NOT NULL`)
  const add = db.prepare('INSERT OR IGNORE INTO window_legacy VALUES(?,?)')
  const evidence = db.prepare(`SELECT stamp FROM research_notes
    WHERE kind='plugin' AND source='plugin' AND chat=? AND audience=? AND stamp IS NOT NULL AND status='active'`)
  const unscoped = db.prepare(`SELECT 1 FROM research_notes WHERE chat=? AND kind<>'plugin'
    UNION ALL SELECT 1 FROM research_grants WHERE target IN (?,?) LIMIT 1`)
  const owner = db.prepare(`SELECT c.messages,c.projectId,c.provider,c.model,a.stream,a.account,
    coalesce(s.epoch,0) AS epoch,s.study,coalesce(s.enabled,1) AS enabled,coalesce(s.phase,'active') AS phase
    FROM chats c JOIN window_access a ON a.chat=c.id AND a.project=c.projectId AND a.provider=c.provider AND a.model=c.model
    LEFT JOIN research_sessions s ON c.id=s.chat WHERE c.id=?`)
  let id, proof
  for (const row of db
    .prepare('SELECT * FROM window_turns WHERE audience IS NOT NULL ORDER BY chat,seq')
    .iterate()) {
    if (id !== row.chat) {
      id = row.chat
      const chat = owner.get(id)
      proof = undefined
      if (
        chat?.account &&
        chat.enabled &&
        chat.phase === 'active' &&
        !chat.study &&
        !unscoped.get(id, 'c:' + id, 'p:' + chat.projectId)
      ) {
        proof = { ...chat, messages: JSON.parse(chat.messages), records: new Map() }
      }
    }
    let verified = false
    if (proof && proof.stream === row.stream && proof.epoch === row.epoch && row.task) {
      const pair = JSON.parse(row.pair),
        task = JSON.parse(row.task),
        last = task.lastSuccess
      const anchor = Number.isSafeInteger(pair.anchor) && proof.messages[pair.anchor]
      if (
        last &&
        Number.isSafeInteger(task.completed) &&
        task.completed > 0 &&
        typeof last.plugin === 'string' &&
        /^[a-z][a-z0-9_-]{0,63}$/.test(last.plugin) &&
        Number.isSafeInteger(last.version) &&
        last.version >= 0 &&
        pair.prompts?.length === 1 &&
        anchor?.role === 'you' &&
        anchor.text.trim() === pair.prompts[0]
      ) {
        if (!proof.records.has(row.audience)) {
          const keys = new Set()
          for (const { stamp } of evidence.iterate(id, row.audience)) {
            const e = JSON.parse(stamp)
            if (e.doc && e.version !== undefined) keys.add(e.plugin + ':' + e.version)
          }
          proof.records.set(row.audience, keys)
        }
        try {
          statement(pair.prompts[0])
          verified = proof.records.get(row.audience).has(last.plugin + ':' + last.version)
        } catch {
          /* The original remains in the local conversation. */
        }
      }
    }
    add.run(row.seq, +verified)
  }
}

function legacyReceipt(pair, task) {
  const { plugin, version } = task.lastSuccess
  return {
    pair: {
      prompts: pair.prompts,
      answer:
        '旧版宿主曾记录 ' +
        task.completed +
        ' 次成功操作。旧答复仅保留在本机，行动前需要核对当前工程。',
    },
    task: {
      status: task.status === 'finished' ? 'finished' : 'active',
      latestRequest: pair.prompts[0],
      completed: task.completed,
      lastSuccess: { plugin, version },
    },
  }
}

// Model selection is an intentional window hand-off, never a grant for
// private research. Replacing the credential in place cannot do this.
export function selectModel(db, chat, old, selected) {
  if (!selected) {
    db.prepare('DELETE FROM window_access WHERE chat=?').run(chat.id)
    return
  }
  db.prepare(
    `UPDATE window_access SET provider=?,model=?,account=(SELECT account FROM window_identities i
     WHERE i.chat=window_access.chat AND i.stream=window_access.stream AND i.provider=?)
    WHERE chat=? AND project=? AND provider=? AND model=?`,
  ).run(chat.provider, chat.model, chat.provider, chat.id, chat.projectId, old.provider, old.model)
}

const binding = (db, id) => db.prepare('SELECT * FROM window_access WHERE chat=?').get(id)
function bind(db, w) {
  if (w.account)
    db.prepare('INSERT OR IGNORE INTO window_identities VALUES(?,?,?,?)').run(
      w.chat,
      w.stream,
      w.provider,
      w.account,
    )
  db.prepare('INSERT OR REPLACE INTO window_access VALUES(?,?,?,?,?,?)').run(
    w.chat,
    w.project,
    w.stream,
    w.provider,
    w.model,
    w.account,
  )
}

// A board is a validity check on evidence. It is never the identity of a
// conversation. Only legacy records lacking provenance require the exact board.
function readEntries(db, w, research, state) {
  const allowed = new Map()
  function eligible(id) {
    if (!allowed.has(id)) {
      const [row] = visible(db, research, state, { id })
      allowed.set(id, !!row?.text && !row.access && !row.validity && row.kind !== 'field')
    }
    return allowed.get(id)
  }
  const rows = []
  w.sources = new Set()
  w.legacy = false
  w.revision = 0
  w.excluded = 0
  w.partial = 0
  w.task = undefined
  const query = db.prepare(
    `SELECT t.seq,t.pair,t.task,t.audience,t.epoch,t.board,l.receipt
    FROM window_turns t LEFT JOIN window_legacy l ON t.seq=l.seq
    WHERE chat=? AND stream=? ORDER BY t.seq`,
  )
  for (const row of query.iterate(w.chat, w.stream)) {
    w.revision = row.seq
    let pair = JSON.parse(row.pair)
    let task = JSON.parse(row.task || 'null')
    w.excluded++
    // A new, unavailable task must never reactivate the previous task's plan.
    if (task?.localId && w.task && task.localId !== w.task.localId) w.task = undefined
    if (task?.status === 'finished') w.task = undefined
    if (pair.receiptOnly && !row.audience) {
      if (task?.localId && task.localId === w.task?.localId) task = { ...w.task, ...task }
      w.partial++
    } else if (row.receipt != null) {
      if (
        !row.receipt ||
        row.audience !== research.audience ||
        row.epoch !== research.epoch ||
        !enabled(research)
      )
        continue
      const recovered = legacyReceipt(pair, task)
      pair = recovered.pair
      task = recovered.task
      w.partial++
    } else if (row.audience) {
      const audience =
        row.audience === research.audience && row.epoch === research.epoch && enabled(research)
      const basis = pair.basis
      if (!basis) {
        if (!audience || row.board !== w.board) continue
        w.legacy = true
      } else if (
        audience &&
        basis.study === (research.study ?? null) &&
        basis.ids.length &&
        basis.ids.every(eligible)
      ) {
        for (const id of basis.ids) w.sources.add(id)
      } else if (pair.publicPart && safePair(pair.publicPart)) {
        // Only an independent host receipt and any earlier eligible goal.
        pair = pair.publicPart
        task =
          pair.progress?.localId && pair.progress.localId === w.task?.localId
            ? { ...w.task, ...pair.progress }
            : pair.progress
        w.partial++
      } else continue
    }
    if (!safePair(pair)) continue
    w.excluded--
    rows.push({ seq: row.seq, pair, task })
    if (task) w.task = task
  }
  return rows
}

export function openWindow(db, chat, identity, research, board, capacity, state) {
  const { id, projectId: project, provider, model } = chat
  const account = digest([provider, identity])
  const access = binding(db, id)
  const matches =
    access &&
    access.project === project &&
    access.provider === provider &&
    access.model === model &&
    (!access.account || access.account === account)
  const w = {
    chat: id,
    project,
    provider,
    model,
    account,
    board: digest([board, research.study]),
    stream: matches ? access.stream : undefined,
    previous: access?.stream,
    epoch: research.epoch,
    audience: research.audience,
    pairs: [],
    revision: 0,
    sources: new Set(),
    usage: { used: 0, capacity: defaultWindow, estimated: true, revision: 0, turns: 0 },
  }
  if (!matches) return w
  const rows = readEntries(db, w, research, state)
  return projectHistory(db, w, rows, capacity)
}

// Lock the exact journal head that the model saw. Committing a stale turn
// cannot silently append to a revised chat, another account or a fork.
function writable(db, w) {
  const previous = binding(db, w.chat)
  if (previous?.stream !== w.previous) return false
  if (!w.stream) return true
  return (
    previous?.provider === w.provider &&
    previous?.model === w.model &&
    (!previous?.account || previous.account === w.account) &&
    db
      .prepare('SELECT coalesce(max(seq),0) n FROM window_turns WHERE chat=? AND stream=?')
      .get(w.chat, w.stream).n === w.revision
  )
}

function attach(db, w) {
  w.stream ??= randomUUID()
  bind(db, w)
  w.previous = w.stream
}
export function startRun(db, w, request, anchor, fresh, hint) {
  if (!writable(db, w)) reject('对话已在其他页面更新，请先打开最新记录。')
  if (
    db
      .prepare('SELECT 1 FROM window_runs WHERE request=? OR (chat=? AND anchor=?)')
      .get(request, w.chat, anchor)
  )
    reject('这条消息已提交，请核对当前进度，避免重复操作。')
  const now = Date.now()
  attach(db, w)
  db.prepare(
    `UPDATE window_runs SET state='interrupted' WHERE chat=? AND stream=? AND state='working'`,
  ).run(w.chat, w.stream)
  db.prepare(
    `INSERT INTO window_runs(request,chat,stream,anchor,provider,model,started,updated,state,fresh,hint)
    VALUES(?,?,?,?,?,?,?,?,'working',?,?)`,
  ).run(request, w.chat, w.stream, anchor, w.provider, w.model, now, now, +fresh, hint ?? null)
  w.baseRevision = w.revision
  w.request = request
}

function insert(db, w, pair, task) {
  const json = JSON.stringify(pair)
  const scoped = pair.portable === false
  const result = db
    .prepare(
      `INSERT INTO window_turns(chat,stream,audience,epoch,board,pair,task,tokens)
    VALUES(?,?,?,?,?,?,?,?)`,
    )
    .run(
      w.chat,
      w.stream,
      scoped ? w.audience : null,
      scoped ? w.epoch : null,
      scoped ? w.board : null,
      json,
      task ? JSON.stringify(task) : null,
      Buffer.byteLength(json) + 32,
    )
  w.revision = Number(result.lastInsertRowid)
}

export function appendWindow(db, w, pair, task, research, state) {
  if (!writable(db, w)) return false
  if (
    w.request &&
    !db.prepare("SELECT 1 FROM window_runs WHERE request=? AND state='working'").get(w.request)
  )
    return false
  attach(db, w)
  insert(db, w, pair, task)
  const rows = readEntries(db, w, research, state)
  projectHistory(db, w, rows, defaultWindow, true)
  return true
}

export function forkWindow(db, original, fork, index) {
  const w = binding(db, original.id)
  if (!w || w.provider !== fork.provider || w.model !== fork.model || !w.account) return
  const copy = { ...w, chat: fork.id, stream: randomUUID() }
  const rows = db
    .prepare(
      'SELECT pair,task FROM window_turns WHERE chat=? AND stream=? AND audience IS NULL ORDER BY seq',
    )
    .all(original.id, w.stream)
  for (const { pair: json, task } of rows) {
    const pair = JSON.parse(json)
    const i = pair.anchor
    if (!Number.isSafeInteger(i) || i < 0 || i >= index || !safePair(pair)) continue
    const prompt = fork.messages[i]
    if (prompt?.role !== 'you' || prompt.text.trim() !== pair.prompts.at(-1)) continue
    const next = fork.messages
      .slice(i + 1)
      .find((m) => ['agent', 'you', 'boundary'].includes(m.role))
    if (next?.role !== 'agent' || next.text !== pair.answer) continue
    bind(db, copy)
    db.prepare(
      `INSERT OR IGNORE INTO window_identities
      SELECT ?,?,provider,account FROM window_identities WHERE chat=? AND stream=?`,
    ).run(copy.chat, copy.stream, w.chat, w.stream)
    insert(db, copy, pair, task ? JSON.parse(task) : undefined)
  }
}

// Conversation-owned, host-committed history. Display messages, old contexts,
// provider reasoning and raw tool items are never sources for this journal.
import { randomUUID } from 'node:crypto'
import { digest } from './research/records.mjs'
import { checkText } from './contract.mjs'

export const windowSchema = `
CREATE TABLE IF NOT EXISTS window_access(
 chat TEXT PRIMARY KEY REFERENCES chats(id), project TEXT NOT NULL, stream TEXT NOT NULL,
 provider TEXT NOT NULL, model TEXT NOT NULL, account TEXT
);
CREATE TABLE IF NOT EXISTS window_turns(
 seq INTEGER PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), stream TEXT NOT NULL,
 audience TEXT, epoch INTEGER, board TEXT, pair TEXT NOT NULL,
 task TEXT, tokens INTEGER NOT NULL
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

// Model selection is an intentional window hand-off, never a grant for
// private research. Replacing the credential in place cannot do this.
export function selectModel(db, chat, old, selected) {
  if (!selected) {
    db.prepare('DELETE FROM window_access WHERE chat=?').run(chat.id)
    return
  }
  db.prepare(
    `UPDATE window_access SET provider=?,model=?,account=CASE WHEN provider=? THEN account ELSE NULL END
    WHERE chat=? AND project=? AND provider=? AND model=?`,
  ).run(chat.provider, chat.model, chat.provider, chat.id, chat.projectId, old.provider, old.model)
}

const binding = (db, id) => db.prepare('SELECT * FROM window_access WHERE chat=?').get(id)
function bind(db, w) {
  db.prepare('INSERT OR REPLACE INTO window_access VALUES(?,?,?,?,?,?)').run(
    w.chat,
    w.project,
    w.stream,
    w.provider,
    w.model,
    w.account,
  )
}

export function openWindow(db, chat, identity, research, board, capacity) {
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
  }
  if (!matches) return w
  // Reserve space for tools, the request, and completion. Budgeting the read
  // never shortens the journal when a smaller model enters the window.
  let space = Math.max(0, Math.floor(capacity * 0.84) - 16000)
  const recent = db.prepare(`SELECT pair,tokens,task,audience FROM window_turns
    WHERE chat=? AND stream=? AND (audience IS NULL OR (audience=? AND epoch=? AND board=?))
    ORDER BY seq DESC`)
  for (const row of recent.iterate(id, w.stream, research.audience, research.epoch, w.board)) {
    if (!w.task && row.task) {
      w.task = JSON.parse(row.task)
      w.scopedTask = !!row.audience
    }
    if (row.tokens > space) break
    const pair = JSON.parse(row.pair)
    if (!safePair(pair)) continue
    space -= row.tokens
    w.pairs.push(pair)
  }
  w.pairs.reverse()
  return w
}

function insert(db, w, pair, task) {
  const json = JSON.stringify(pair)
  const scoped = pair.portable === false
  db.prepare(
    `INSERT INTO window_turns(chat,stream,audience,epoch,board,pair,task,tokens)
    VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    w.chat,
    w.stream,
    scoped ? w.audience : null,
    scoped ? w.epoch : null,
    scoped ? w.board : null,
    json,
    task ? JSON.stringify(task) : null,
    Buffer.byteLength(json) + 32,
  )
}

export function appendWindow(db, w, pair, task) {
  const previous = binding(db, w.chat)
  if (previous?.stream !== w.previous) return
  w.stream ??= randomUUID()
  bind(db, w)
  w.previous = w.stream
  insert(db, w, pair, task)
}

export function forkWindow(db, original, fork, index) {
  const w = binding(db, original.id)
  if (!w || w.provider !== fork.provider || w.model !== fork.model || !w.account) return
  const copy = { ...w, chat: fork.id, stream: randomUUID() }
  const rows = db
    .prepare(
      'SELECT pair FROM window_turns WHERE chat=? AND stream=? AND audience IS NULL ORDER BY seq',
    )
    .all(original.id, w.stream)
  for (const { pair: json } of rows) {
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
    insert(db, copy, pair)
  }
}

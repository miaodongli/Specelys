// The window budget is a local estimate over approved text. It never uses the
// chargeable total of all model calls or the size of an ephemeral Core thread.
import { defaultWindow, estimate, trigger } from './capacity.mjs'
import { checkText } from './contract.mjs'

export const budgetSchema = `
CREATE TABLE IF NOT EXISTS window_folds(
 chat TEXT NOT NULL REFERENCES chats(id), stream TEXT NOT NULL, revision INTEGER NOT NULL,
 through INTEGER NOT NULL, before INTEGER NOT NULL, after INTEGER NOT NULL, created INTEGER NOT NULL,
 PRIMARY KEY(chat,stream,revision)
);
CREATE TABLE IF NOT EXISTS window_runs(
 request TEXT PRIMARY KEY, chat TEXT NOT NULL REFERENCES chats(id), stream TEXT NOT NULL,
 anchor INTEGER, provider TEXT NOT NULL, model TEXT NOT NULL, started INTEGER NOT NULL,
 updated INTEGER NOT NULL, state TEXT NOT NULL, fresh INTEGER NOT NULL,
 completed INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0,
 usage TEXT, compacted INTEGER, revision INTEGER, hint TEXT
);
CREATE INDEX IF NOT EXISTS window_activity ON window_runs(chat,stream,started DESC);
CREATE UNIQUE INDEX IF NOT EXISTS window_once ON window_runs(chat,anchor) WHERE anchor IS NOT NULL;
`

const cost = (p) => estimate(JSON.stringify([p.prompts, p.answer])) + 10
const weight = (p) => Buffer.byteLength(JSON.stringify([p.prompts, p.answer])) + 72
const head = (s, limit) => Array.from(s).slice(0, limit).join('')
function excerpt(s, limit) {
  if (s.length <= limit) return s
  const parts = s.split(/(?<=[。！？!?\n])/u)
  const important = parts
    .slice(1, -1)
    .filter((p) => /必须|禁止|不要|约束|改为|更正|决定|下一步|待确认|must|instead|never/i.test(p))
  const end = Array.from(s)
    .slice(-Math.floor(limit / 3))
    .join('')
  return head([parts[0], ...important].join(' '), Math.floor((limit * 2) / 3)) + '…' + end
}

// Save a cut, never a privileged summary. Materialize from the *currently*
// eligible fragments on every read, including after a model change or revoke.
function digestHistory(rows, bytes) {
  if (!rows.length || bytes < 480) return
  const lines = []
  const label = '窗口历史摘要（仅供接续，不代表当前现场、核验结论或授权）'
  const selected = new Set()
  // Keep the opening requirement, explicit decisions and the most recent work.
  const decisions = rows.filter(
    (r) =>
      r.task?.constraints ||
      r.task?.plan ||
      r.task?.question ||
      /不要|改为|确认|必须|决定|更正|约束|instead|must/i.test(r.pair.prompts.join(' ')),
  )
  const priority = [rows[0], rows.at(-1), ...decisions.reverse(), ...rows.slice().reverse()]
  let space = Math.min(bytes - 240, 14500)
  for (const r of priority) {
    if (selected.has(r.seq)) continue
    selected.add(r.seq)
    const p = r.pair,
      t = r.task
    const notes = [t?.goal, t?.constraints, t?.plan, t?.next, t?.question].filter(Boolean)
    const brief =
      excerpt(p.prompts.join(' '), 180) +
      ' → ' +
      excerpt(p.answer, 180) +
      (notes.length ? ' · ' + excerpt(notes.join(' '), 180) : '')
    const length = Buffer.byteLength(JSON.stringify(brief)) + 8
    if (length > space) continue
    space -= length
    lines.push([r.seq, brief])
    if (space < 80) break
  }
  if (!lines.length) return
  const text = lines
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1])
    .join('\n')
  // Do not splice text that fails the outbound checks into a prompt.
  try {
    for (let i = 0; i < text.length; i += 2200) checkText(text.slice(i, i + 2400))
  } catch {
    return
  }
  const pair = { prompts: [label], answer: text, summary: true }
  if (weight(pair) <= bytes) return pair
}

export function projectHistory(db, w, rows, capacity, commit = false) {
  const last = db
    .prepare('SELECT * FROM window_folds WHERE chat=? AND stream=? ORDER BY revision DESC LIMIT 1')
    .get(w.chat, w.stream)
  let through = last?.through ?? 0
  let split = rows.findIndex((r) => r.seq > through)
  if (split < 0) split = rows.length
  const taskCost = w.task
    ? estimate(
        JSON.stringify(w.task, (key, value) =>
          ['documentKey', 'localId'].includes(key) ? undefined : value,
        ),
      )
    : 0
  let tail = taskCost
  for (let i = split; i < rows.length; i++) tail += cost(rows[i].pair)
  let summary = digestHistory(rows.slice(0, split), 15000)
  const before = tail + (summary ? cost(summary) : 0)
  if (before >= trigger(defaultWindow)) {
    while (split < rows.length && tail > defaultWindow * 0.58) {
      through = rows[split].seq
      tail -= cost(rows[split++].pair)
    }
    summary = digestHistory(rows.slice(0, split), 15000)
  }
  const used = tail + (summary ? cost(summary) : 0)
  let compacted = last?.created
  if (commit && through > (last?.through ?? 0)) {
    compacted = Date.now()
    db.prepare('INSERT INTO window_folds VALUES(?,?,?,?,?,?,?)').run(
      w.chat,
      w.stream,
      w.revision,
      through,
      before,
      used,
      compacted,
    )
    w.folded = true
  }
  w.usage = {
    used,
    capacity: defaultWindow,
    estimated: true,
    compacted,
    revision: w.revision,
    through,
    turns: rows.length,
    excluded: w.excluded,
    partial: w.partial,
    ...(last ? { priorSize: last.before, foldedSize: last.after } : {}),
  }
  // UTF-8 upper bound for admission only. Small models get a shorter projection
  // without changing the fold or the durable window.
  const reserveForRequest = Math.min(16000, Math.max(8000, Math.ceil(capacity * 0.6)))
  const room = Math.max(0, Math.floor(capacity * 0.84) - reserveForRequest)
  let free = room
  let start = rows.length
  for (let i = rows.length - 1; i >= split; i--) {
    const n = weight(rows[i].pair)
    const reserve = i ? Math.min(15000, Math.floor(room / 5)) : 0
    if (n > free - (start < rows.length ? reserve : 0)) break
    free -= n
    start = i
  }
  const brief =
    start === split && summary && weight(summary) <= free
      ? summary
      : digestHistory(rows.slice(0, start), free)
  w.pairs = rows.slice(start).map(({ pair: { prompts, answer } }) => ({ prompts, answer }))
  if (brief) w.pairs.unshift(brief)
  w.usage.shortened = start > split
  return w
}

export function runInfo(db, w, internal = false) {
  if (!w.stream) return {}
  const last = db
    .prepare('SELECT * FROM window_runs WHERE chat=? AND stream=? ORDER BY rowid DESC LIMIT 1')
    .get(w.chat, w.stream)
  if (!last) return {}
  const point = db
    .prepare(
      `SELECT max(CASE WHEN fresh=1 THEN started END) rebuilt, max(compacted) compacted,
      count(CASE WHEN state='complete' AND revision IS NULL THEN 1 END) local,
      sum(json_extract(usage,'$.billing.input')) input, sum(json_extract(usage,'$.billing.cached')) cached,
      sum(json_extract(usage,'$.billing.output')) output, sum(json_extract(usage,'$.billing.reports')) reports
      FROM window_runs WHERE chat=? AND stream=?`,
    )
    .get(w.chat, w.stream)
  const model = last.usage
    ? { ...JSON.parse(last.usage), provider: last.provider, model: last.model, at: last.updated }
    : null
  return {
    model,
    ...(internal && last.hint && last.state !== 'complete' ? { hint: JSON.parse(last.hint) } : {}),
    ...(point.reports
      ? {
          billing: {
            reports: point.reports,
            input: point.input,
            cached: point.cached,
            output: point.output,
          },
        }
      : {}),
    excluded: (w.excluded || 0) + point.local,
    rebuilt: point.rebuilt,
    nativeCompact: point.compacted,
    last: {
      state: last.state,
      completed: last.completed,
      failed: last.failed,
      pending: last.pending,
      at: last.updated,
    },
  }
}

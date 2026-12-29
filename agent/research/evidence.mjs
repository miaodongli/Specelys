// Receipts have already passed release.mjs. Store only the identity and version
// needed to challenge a result. No values, receipt text, document names or file data.
import { digest, insertNote, uuid } from './records.mjs'

const validNumber = (n) => Number.isSafeInteger(n) && n >= 0
export function board(state) {
  const items = new Map()
  if (Array.isArray(state?.plugins))
    for (const p of state.plugins.slice(0, 64)) {
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(p?.id) || !uuid(p.document) || !validNumber(p.version))
        continue
      items.set(p.id, { doc: digest([p.id, p.document]), version: p.version })
    }
  return items
}
export const activations = (state) => {
  // The bridge merges enabled activations from the host before assembling
  // the prompt. Even an idle plugin can have changed its operation schema.
  const installed = Array.isArray(state?.plugins)
    ? state.plugins
        .filter((p) => typeof p?.id === 'string' && /^[a-f0-9]{32}$/.test(p.generation))
        .map((p) => [p.id, p.generation])
        .sort(([a], [b]) => a.localeCompare(b))
    : []
  return digest(installed)
}
export const fingerprint = (state) => {
  const documents = [...board(state)].sort(([a], [b]) => a.localeCompare(b))
  return digest([documents, activations(state)])
}

// A new workspace version makes old checks uncertain until the plugin
// certifies the individual revisions again. Equality of labels is insufficient.
export function validity(db, open, stamp) {
  const { plugin, doc, version, sample, revision } = JSON.parse(stamp)
  const now = open.get(plugin)
  if (!now || now.doc !== doc) return 'unavailable'
  if (!sample) return now.version === version ? 'current' : 'stale'
  const row = db.prepare('SELECT * FROM sample_checks WHERE doc=? AND sample=?').get(doc, sample)
  if (!row || row.version !== now.version) return 'unverified'
  return row.revision === revision ? 'current' : 'stale'
}

export function observe(db, scope, state, plugin, out) {
  const item = board(state).get(plugin)
  if (!out.ok || !item || !validNumber(out.version) || out.version !== item.version) return []
  const { doc, version } = item
  const stamps = []
  const checks = new Map()
  for (const v of out.data?.versions ?? []) {
    if (typeof v.id !== 'string' || !validNumber(v.revision) || checks.has(v.id)) return []
    checks.set(v.id, v.revision)
  }
  if (checks.size) {
    const upsert =
      db.prepare(`INSERT INTO sample_checks(doc,sample,revision,version) VALUES(?,?,?,?)
      ON CONFLICT(doc,sample) DO UPDATE SET version=excluded.version,revision=excluded.revision
      WHERE excluded.version>=sample_checks.version`)
    for (const [sample, revision] of checks) {
      upsert.run(doc, sample, revision, version)
      stamps.push({ plugin, doc, sample, revision })
    }
  }
  if (out.resultId || (out.data && !checks.size))
    stamps.push({ plugin, doc, version, result: out.resultId })
  const saved = []
  for (const info of stamps) {
    const stamp = JSON.stringify(info)
    const found = db
      .prepare('SELECT id,status,study FROM research_notes WHERE chat=? AND audience=? AND stamp=?')
      .get(scope.chat, scope.audience, stamp)
    if (found && (found.status !== 'active' || (found.study && found.study !== scope.study)))
      continue
    const text =
      info.plugin +
      ' · ' +
      (info.sample
        ? info.sample + ' · 修订 ' + info.revision
        : '工程版本 ' + version + (info.result ? ' · ' + info.result : ''))
    const id =
      found?.id ??
      insertNote(db, scope, { kind: 'plugin', source: 'plugin', status: 'active', text, stamp })
    saved.push({
      id,
      ...(info.sample ? { sample: info.sample, revision: info.revision } : { version }),
    })
  }
  return saved
}

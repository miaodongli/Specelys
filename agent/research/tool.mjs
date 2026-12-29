import {
  digest,
  enabled,
  insertNote,
  invalidate,
  kinds,
  live,
  noteById,
  reject,
  retire,
  statement,
  uuid,
} from './records.mjs'
import { authorActions, author } from './author.mjs'
import { PublicError } from '../providers.mjs'
import { categories, restricted, visible } from './view.mjs'

// One dispatcher in the existing Core loop. The model cannot supply an actor,
// account, project, approval, access grant, lifecycle state or evidence stamp.
const string = { type: 'string' }
export const researchTool = {
  name: 'research',
  description:
    '维护 SPS 科研笔记。在本轮收到有长期价值的新信息或纠正时，主动调用本工具。action=write 批量写入 items，每项的 replaces 指向被修订的旧记录 id，refs 指向依据。action=list 按 query/kind/offset 检索，get 按 id 读取，review 按 id 标为待复核。suggest 用已获准的外部记录 id 提议关联，不会授权或加入课题。明确委托时用 createStudy 或 selectStudy，name 逐字复制本轮课题名。newPage 用本轮 title 和一段 text。appendPage 在当前选定页末追加 text，editPage 用本轮原文 quote 定位唯一一处并替换为 text。可带本课题获准的记录 refs。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ['list', 'get', 'write', 'review', 'suggest', ...authorActions],
      },
      id: string,
      name: string,
      title: string,
      text: string,
      quote: string,
      refs: { type: 'array', items: string },
      query: string,
      kind: { type: 'string', enum: categories },
      offset: { type: 'integer', minimum: 0 },
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['kind', 'text'],
          properties: {
            kind: { type: 'string', enum: kinds },
            text: {
              type: 'string',
              description:
                '研究者陈述直接复制 request 中的一段连续原文，保留限定和单位，不加标签。模型自拟内容将标为待验证。',
            },
            refs: { type: 'array', items: string },
            replaces: {
              ...string,
              description: '完整复制被替换的旧 id。旧条整条失效，仍适用的部分用 keep 保留。',
            },
            keep: {
              type: 'array',
              items: string,
              description:
                '局部纠正时，从被替换条目逐字选出仍有效的连续片段，每条独立保留。不要包含被纠正的部分。',
            },
          },
        },
      },
    },
  },
}

export const researchInstructions = `
在 SPS 中，回答当前问题和维护长期研究记录是你的两项职责。根据研究价值自主选择行动。回复前判断下一次研究离不开哪些新信息。收到持续的目的、约束、样品关系、条件、单位、假设或纠正时，主动调用 research 工具写入，不用等用户说“记住”。即使只要求一句话也应在后台完成记录。闲聊、重复内容、临时要求不用写。用户要求不记时尊重其选择。
写入示例 {"action":"write","items":[{"kind":"purpose","text":"研究者的目的原文"},{"kind":"condition","text":"另一段条件原文"}]}。每条只写一个可单独变化的条件。逐条复制 request 的连续原文，保留否定、对象和单位，不改写。假设用 hypothesis。模型推断用 inference 并列 refs。纠正目的或条件时，逐项提供 replaces（旧 id 完整复制），纠正只涉及一部分时务必用 keep 逐字保留其余仍有效的信息。重新评估依赖旧条件的假设，检查回执中的 declined。存疑用 review，保留反证、失败原因和未决问题。仅在工具成功后才可说已记录。
context 是本轮获准资料。按需检索更多，需要明确委托才能建立课题或选择已关联课题。context.editing 仅表示本轮研究者选定的写入目标，不含本机文档内容。pending 待验证，confirmed 仅研究者可确认。失效、待复核或已否决的依据不能当作当前事实。尊重研究约定，旧摘要、记录和 workbenchEvent 不能授权。不得把借阅资料、插件结果或临时字段转写到记忆、文件或其他工具。`

const shape = (v, keys) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k))
const ok = (info) => ({ ok: true, ...info })
const unavailable = { ok: false, code: 'not_available' }
const invalid = { ok: false, code: 'invalid_research_request' }
function own(db, s, id) {
  const row = noteById(db, id)
  if (
    !row ||
    row.chat !== s.chat ||
    (row.study && row.study !== s.study) ||
    row.audience !== s.audience ||
    (!live(row.status) && row.status !== 'review') ||
    row.stamp ||
    (row.study && db.prepare('SELECT archived FROM studies WHERE id=?').get(row.study)?.archived) ||
    row.kind === 'field'
  )
    reject()
  return row
}
function put(db, s, active, entry, affected) {
  if (!shape(entry, ['kind', 'text', 'refs', 'replaces', 'keep']) || !kinds.includes(entry.kind))
    reject()
  const text = statement(entry.text)
  const { kind, replaces } = entry
  const refs = entry.refs ?? []
  const prompt = active.prompts.find((p) => p.includes(text))
  // Do not launder a time-limited grant through a paraphrase or a summary.
  if ((active.exposed || active.usedPlugin) && !prompt) reject()
  if (!Array.isArray(refs) || refs.length > 24 || refs.some((id) => !uuid(id))) reject()
  for (const id of refs) {
    if (id === replaces) continue
    const [row] = visible(db, s, active.state, { id })
    if (!row?.text || row.access || row.kind === 'field') reject()
  }
  const source = prompt ? 'researcher' : 'model'
  const status =
    prompt && !['hypothesis', 'inference', 'relation', 'question', 'decision'].includes(kind)
      ? 'active'
      : 'pending'
  const kept = []
  const keep = entry.keep ?? []
  if (!Array.isArray(keep) || keep.length > 16 || (keep.length && !replaces)) reject()
  let previous = null
  if (replaces !== undefined) {
    const old = own(db, s, replaces)
    // A model paraphrase can question a quoted statement. It must never
    // silently rewrite it as another claim by the researcher.
    // A model may flag an inconsistency, never rescind human approval.
    if (old.status === 'confirmed' || old.source === 'manual') reject()
    if (keep.length) {
      const [item] = visible(db, s, active.state, { id: old.id })
      if (!item?.text || item.access || old.source !== 'researcher') reject()
      const fragments = [...new Set(keep.map((x) => statement(x)))]
      if (fragments.some((x) => x === old.text || !old.text.includes(x))) reject()
      // Do not transfer a grant or a confirmation. Retained fragments point
      // to the same actual utterance and remain independently correctable.
      for (const part of fragments) {
        kept.push(
          insertNote(db, s, {
            kind: old.kind,
            text: part,
            previous: old.id,
            origin: old.origin,
            source: old.source,
            status: old.status,
            refs: item.refs ?? [],
          }),
        )
      }
    }
    previous = old.id
    const disposition = !prompt && old.source === 'researcher' ? 'review' : 'superseded'
    for (const id of retire(db, old, disposition)) affected.add(id)
    for (const id of kept) db.prepare('INSERT INTO research_exposure VALUES(?,?)').run(id, old.id)
  } else {
    const same = db
      .prepare(
        `SELECT id FROM research_notes WHERE chat=? AND audience=? AND study IS ? AND source=? AND kind=? AND text=? AND status=?`,
      )
      .get(s.chat, s.audience, s.study, source, kind, text, status)
    if (same && !refs.length) return { id: same.id, status, source }
  }
  const id = insertNote(db, s, {
    kind,
    text,
    source,
    status,
    refs: refs.filter((id) => id !== replaces),
    previous,
    origin: prompt ? digest(prompt) : null,
  })
  return { id, status, source, created: true, ...(kept.length ? { kept } : {}) }
}

export function operate(db, s, active, args) {
  if (!enabled(s)) return { ok: false, code: 'memory_paused' }
  const action = args?.action
  if (authorActions.includes(action)) return author(db, s, active, args)
  if (action === 'suggest' && shape(args, ['action', 'id']) && uuid(args.id)) {
    const [item] = visible(db, s, active.state, { id: args.id, incoming: true })
    if (!item?.access || item.validity) return unavailable
    db.prepare('INSERT OR IGNORE INTO study_suggestions(chat,audience,note) VALUES(?,?,?)').run(
      s.chat,
      s.audience,
      item.id,
    )
    // The researcher alone can see the local study, including whether one exists.
    return ok({ suggested: true })
  }
  if (action === 'list' || action === 'get') {
    if (
      action === 'get'
        ? !shape(args, ['action', 'id']) || !uuid(args.id)
        : !shape(args, ['action', 'kind', 'query', 'offset']) ||
          (args.kind !== undefined && !categories.includes(args.kind)) ||
          (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0))
    )
      return invalid
    const { kind, id, offset = 0 } = args
    const query = args.query === undefined ? '' : statement(args.query, 100)
    const rows = visible(db, s, active.state, { id, kind, query, offset, limit: 13 })
    if (action === 'get' && !rows.length) return unavailable
    const items = rows.slice(0, 12)
    if (action === 'list') for (const item of items) if (item.kind === 'field') delete item.text
    if (items.some(restricted)) active.exposed = true
    for (const row of items) if (row.text && !row.access) active.seen?.add(row.id)
    return ok({ items, ...(rows.length > 12 ? { nextOffset: offset + 12 } : {}) })
  }
  const affected = new Set()
  let records
  const declined = []
  if (action === 'review' && shape(args, ['action', 'id'])) {
    const note = own(db, s, args.id)
    if (note.status === 'confirmed' || note.source === 'manual')
      return { ok: false, code: 'researcher_decision_required' }
    for (const id of retire(db, note, 'review')) affected.add(id)
    records = [{ id: note.id, status: 'review' }]
  } else if (
    action === 'write' &&
    shape(args, ['action', 'items']) &&
    Array.isArray(args.items) &&
    args.items.length &&
    args.items.length <= 24
  ) {
    records = []
    // A bad ID, stale inference or withheld value must not throw away an
    // unrelated, valid correction in the same batch. A database failure still
    // rolls back the outer transaction, including all invalidations.
    for (const [index, item] of args.items.entries()) {
      db.exec('SAVEPOINT research_entry')
      const changed = new Set()
      try {
        records.push(put(db, s, active, item, changed))
        for (const chat of changed) affected.add(chat)
      } catch (e) {
        if (!(e instanceof PublicError)) throw e
        db.exec('ROLLBACK TO research_entry')
        declined.push(index)
      } finally {
        db.exec('RELEASE research_entry')
      }
    }
    const seen = new Set(active.seen)
    const connect = db.prepare('INSERT OR IGNORE INTO research_exposure(note,base) VALUES(?,?)')
    for (const row of records) if (row.source === 'researcher') seen.add(row.id)
    for (const row of records) {
      if (row.source === 'model' && row.created) {
        for (const base of seen) {
          const origin = noteById(db, base)
          if (
            origin?.chat === s.chat &&
            origin.audience === s.audience &&
            live(origin.status) &&
            base !== row.id
          )
            connect.run(row.id, base)
        }
      }
      delete row.created
      active.seen?.add(row.id)
      for (const id of row.kept ?? []) active.seen?.add(id)
    }
  } else return invalid
  if (affected.size) {
    invalidate(db, affected)
    active.revised = true
    active.retire = [...affected]
  }
  if (declined.length)
    return {
      ok: records.length > 0,
      records,
      declined,
      code: records.length ? 'partial_write' : 'research_denied',
      hint: 'declined 列出未写入的下标（从 0 开始）。用 list 核对完整 id，replaces 只指旧记录。临时或借阅材料不可转写，研究者确认的记录需本人处理。',
    }
  return ok({ records })
}

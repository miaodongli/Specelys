// Invoked only through the bundled Core's research tool. The host selects
// a write target, never the model. A selected page is not a read capability.
import { enabled, reject, sessionState, statement, uuid } from './records.mjs'
import { audit, createStudy, selectStudy } from './space.mjs'
import { getPage, savePage } from './pages.mjs'
import { visible } from './view.mjs'

export function targetFor(db, s, target) {
  if (!target) return
  if (!enabled(s) || !uuid(target.study) || target.study !== s.study)
    reject('请在研究记录中选择当前工作课题。')
  if (!target.page) return { study: s.study }
  const page = getPage(db, s.study, target.page)
  if (page.archived || page.revision !== target.revision) reject('笔记已变更，请先查看最新版本。')
  return { study: s.study, page: page.id, revision: page.revision }
}

export const authorActions = ['createStudy', 'selectStudy', 'newPage', 'appendPage', 'editPage']
const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
function replacePassage(node, quote, value) {
  let count = 0
  if (node.type === 'text' && node.text.includes(quote)) {
    count = node.text.split(quote).length - 1
    node.text = node.text.replace(quote, () => value)
  }
  for (const child of node.content ?? []) count += replacePassage(child, quote, value)
  return count
}

export function author(db, s, active, args) {
  if (active.exposed || active.revised || active.usedPlugin) reject()
  const action = args.action
  const allowed = {
    createStudy: ['name'],
    selectStudy: ['name'],
    newPage: ['title', 'text', 'refs'],
    appendPage: ['text', 'refs'],
    editPage: ['quote', 'text', 'refs'],
  }
  if (
    !authorActions.includes(action) ||
    Object.keys(args).some((k) => k !== 'action' && !allowed[action].includes(k))
  )
    reject()
  const intent = {
    createStudy: /(?:建|创建|设立|开设|新增).{0,10}(?:课题|专题)|create.{0,20}study/i,
    selectStudy: /(?:选择|关联|设为|切换|使用).{0,12}(?:课题|专题)|select.{0,20}study/i,
    newPage:
      /(?:建|写|起草|添加|整理|新增).{0,12}(?:笔记|页面|文档|子页)|(?:new|create).{0,20}(?:page|note)/i,
    appendPage: /(?:追加|补充|增补|写入|加到|接着写|添到|续写|append)/i,
    editPage: /(?:改为|修改|替换|改成|修订|replace)/i,
  }[action]
  // A refusal must refer to this operation. “追加一段，不要创建新笔记”
  // allows an append but must never grant a new page. Quoted content is data.
  const forbidden = {
    createStudy: /建|新增|设立|开设|create/i,
    selectStudy: /选择|关联|切换|使用|设为|select/i,
    newPage: /建|新增|添加|起草|写|创建|create|new/i,
    appendPage: /追加|补充|增补|写|加到|添到|改|编辑|append|edit|write/i,
    editPage: /改|编辑|写|替换|修订|replace|edit|write/i,
  }[action]
  const prompts = []
  for (const text of active.prompts) {
    const instruction = text.replace(/“[^”]*”|「[^」]*」|['"][^'"]*['"]|《[^》]*》/gu, ' ')
    if (
      /只(?:是)?(?:说[明说]|讲|解释|讨论|查询|演示)|怎么(?:才能)?(?:写|创建|追加|编辑)|如何(?:写|创建|追加|编辑)|how (?:to|do)/i.test(
        instruction,
      )
    )
      reject()
    for (const part of instruction.split(/[，。！？；,;!?\n]/u)) {
      const negative =
        /(?:不要|别|不得|禁止|不允许|不用|无需|暂不|先不|不能|不许|do not|don't|never)(.*)/i.exec(
          part,
        )
      if (negative && forbidden.test(negative[1])) reject()
    }
    if (intent.test(instruction)) prompts.push(text)
  }
  if (!prompts.length) reject()
  if (['createStudy', 'selectStudy'].includes(action)) {
    const name = statement(args.name, 100)
    if (!prompts.some((t) => t.includes(name))) reject()
    let id
    if (action === 'createStudy') id = createStudy(db, name)
    else {
      const rows = db
        .prepare(
          `SELECT id FROM studies WHERE name=? AND archived=0 AND
        (id IN (SELECT study FROM study_chats WHERE chat=?) OR id IN (SELECT study FROM study_projects WHERE project=?))`,
        )
        .all(name, s.chat, s.projectId)
      if (rows.length !== 1) reject()
      id = rows[0].id
    }
    selectStudy(db, id, s.chat)
    s.study = id
    s.target = undefined
    audit(db, id, id, action, 'model', s.chat)
    return { ok: true, selected: true }
  }
  if (!s.study || sessionState(db, s.chat).study !== s.study) reject()
  const text = statement(args.text)
  const refs = args.refs ?? []
  if (!Array.isArray(refs) || refs.length > 12) reject()
  const links = refs.map((id) => {
    const [n] = visible(db, s, active.state, { id })
    if (!uuid(id) || !n?.text || n.access || n.kind === 'field' || n.kind === 'plugin') reject()
    return { type: 'note', id }
  })
  let spec
  if (action === 'newPage') {
    const title = statement(args.title, 150)
    if (!prompts.some((t) => t.includes(title))) reject()
    spec = { title, body: { type: 'doc', content: [paragraph(text)] }, links }
  } else {
    const target = targetFor(db, s, s.target)
    if (!target?.page) reject()
    spec = getPage(db, s.study, target.page)
    if (action === 'appendPage') (spec.body.content ??= []).push(paragraph(text))
    else {
      const quote = statement(args.quote)
      if (!prompts.some((t) => t.includes(quote)) || replacePassage(spec.body, quote, text) !== 1)
        reject()
    }
    spec.links.push(...links)
  }
  const saved = savePage(db, s.study, spec, 'model', s.chat)
  audit(db, s.study, saved.id, action, 'model', s.chat)
  s.target = { study: s.study, page: saved.id, revision: saved.revision }
  return { ok: true, saved: true, revision: saved.revision }
}

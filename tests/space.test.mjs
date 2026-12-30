import { test } from 'node:test'
import manifest from '../package.json' with { type:'json' }
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  library,
  prepareContext,
  researchCall,
  activeContext,
  remember,
} from '../agent/library.mjs'
function setup(t) {
  const parent = realpathSync(tmpdir()),
    home = mkdtempSync(join(parent, 'sps-space-')),
    old = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = old
    assert.equal(dirname(realpathSync(home)), parent)
    rmSync(home, { recursive: true })
  })
  const row = { provider: 'openai', model: 'gpt-5.4-mini' }
  const root = join(home, '.specelys'),
    dbFile = join(root, 'library.sqlite')
  const ui = (op, params = {}) => library({ action: 'space', op, ...row, ...params }, 'account')
  function project(name) {
    const path = join(home, name)
    mkdirSync(path)
    return library({ action: 'addProject', path }).id
  }
  function chat(projectId = '') {
    const id = randomUUID()
    library({
      action: 'saveChat',
      chat: {
        ...row,
        projectId,
        id,
        updated: Date.now(),
        messages: [{ role: 'you', text: '讨论任务' }],
      },
    })
    const context = (model = row.model) =>
      prepareContext({ ...row, model, projectId, conversationId: id }, 'account')
    const run = (args, prompt = '', ctx = context(), extra = {}) =>
      researchCall(ctx, { prompts: [prompt], ...extra }, args)
    return { id, context, run }
  }
  return { ui, root, dbFile, chat, project, home }
}
const doc = (text) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
test('0.18 合成旧库升级保留授权和逐行内容，快照可独立回退且不会重复迁移', (t) => {
  const { dbFile, root, project, chat, ui } = setup(t)
  const p = project('旧目录'),
    a = chat(p),
    b = chat(p)
  const response = a.run(
    { action: 'write', items: [{ kind: 'condition', text: '严格控温' }] },
    '严格控温',
  )
  const id = response.records[0].id
  library(
    {
      action: 'research',
      provider: 'openai',
      model: 'gpt-5.4-mini',
      projectId: p,
      conversationId: a.id,
      op: 'grant',
      epoch: 0,
      id,
      expected: 'active',
      target: { chat: b.id },
      mode: 'read',
    },
    'account',
  )
  const db = new DatabaseSync(dbFile)
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='research_notes'").get().sql
  db.exec(
    'PRAGMA foreign_keys=OFF;PRAGMA user_version=0;BEGIN;' +
      sql
        .replace('research_notes', 'old_rows')
        .replace('chat TEXT REFERENCES', 'chat TEXT NOT NULL REFERENCES') +
      ';INSERT INTO old_rows SELECT * FROM research_notes; DROP TABLE research_notes;ALTER TABLE old_rows RENAME TO research_notes;COMMIT',
  )
  const tables = [
    'projects',
    'chats',
    'research_sessions',
    'research_notes',
    'research_grants',
    'research_refs',
    'research_exposure',
    'studies',
    'preferences',
  ]
  const snapshot = (db) =>
    tables.map((k) => db.prepare('SELECT * FROM ' + k + ' ORDER BY rowid').all())
  const before = snapshot(db)
  db.close()
  assert.equal(ui('list').studies.length, 0)
  assert.equal(b.run({ action: 'get', id }).items[0].text, '严格控温')
  const upgraded = new DatabaseSync(dbFile)
  assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, 20)
  assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), [])
  assert.deepEqual(snapshot(upgraded), before)
  upgraded.close()
  const backups = readdirSync(root).filter((n) => n.startsWith('library.before-'+manifest.version+'.'))
  assert.equal(backups.length, 1)
  const backup = join(root, backups[0])
  assert.equal(statSync(backup).mode & 0o077, 0)
  const recovered = join(root, 'test-restore.sqlite')
  copyFileSync(backup, recovered)
  const rollback = new DatabaseSync(recovered)
  assert.equal(rollback.prepare('PRAGMA user_version').get().user_version, 0)
  assert.deepEqual(snapshot(rollback), before)
  assert.equal(
    rollback.prepare("SELECT * FROM pragma_table_info('research_notes') WHERE name='chat'").get()
      .notnull,
    1,
  )
  rollback.close()
})
test('纯本地课题、树形笔记和结构化记录无需聊天，引用可追溯，拒绝环和版本冲突', (t) => {
  const { ui, dbFile } = setup(t)
  const study = ui('createStudy', { name: '独立课题' }).id
  const note = ui('add', { study, kind: 'purpose', text: '阶段目标' }).id
  const p = ui('savePage', {
    study,
    title: '复核',
    body: doc('本机笔记'),
    links: [{ type: 'note', id: note }],
  }).id
  const sub = ui('savePage', { study, parent: p, title: '第二节', body: doc('约束') }).id
  const params = { id: p, study, title: '复核记录', body: doc('已整理'), revision: 1 }
  assert.throws(() => ui('savePage', { ...params, parent: sub }))
  ui('savePage', params)
  assert.throws(() => ui('savePage', params))
  assert.deepEqual(ui('page', { study, id: p, revision: 1 }).page.body, doc('本机笔记'))
  assert.deepEqual(ui('page', { study, id: p, revision: 1 }).page.links, [
    { type: 'note', id: note },
  ])
  assert.equal(ui('list', { study, query: '约束' }).pages[0].id, sub)
  assert.throws(() =>
    ui('savePage', {
      study,
      title: '恶意',
      body: { type: 'doc', content: [{ type: 'image', attrs: { src: 'https://invalid' } }] },
    }),
  )
  assert.throws(() => ui('add', { study, text: '1,2,3,4,5,6,7', kind: 'condition' }))
  assert.equal(library({ action: 'index' }).chats.length, 0)
  const db = new DatabaseSync(dbFile)
  assert.equal(db.prepare('SELECT count(*) AS n FROM chats').get().n, 0)
  assert.equal(db.prepare('SELECT chat FROM research_notes WHERE id=?').get(note).chat, null)
  db.close()
})
test('多对多课题关联不能代替记录授权，撤权只回收受影响对话', (t) => {
  const { ui, project, chat } = setup(t)
  const p = project('甲'),
    q = project('乙'),
    a = chat(p),
    b = chat(q)
  const study = ui('createStudy', { name: '研究' }).id
  const other = ui('createStudy', { name: '研究二' }).id
  for (const id of [p, q]) ui('linkProject', { study, project: id, linked: true })
  for (const c of [a, b]) ui('selectStudy', { study, chat: c.id })
  ui('selectStudy', { study: other, chat: b.id })
  assert.equal(ui('list', { study }).projects.length, 2)
  assert.equal(ui('list', { study }).chats.length, 2)
  const { id } = ui('add', { study, text: '仅限本机', kind: 'condition' })
  assert.equal(b.run({ action: 'get', id }).ok, false)
  assert.equal(a.run({ action: 'get', id }).ok, false)
  ui('grant', { study, id, expected: 'active', mode: 'read', target: { chat: a.id } })
  const aa = a.context(),
    bb = b.context()
  assert.equal(a.run({ action: 'get', id }).items[0].text, '仅限本机')
  assert.equal(b.run({ action: 'get', id }).ok, false)
  const row = ui('list', { study }).notes.find((n) => n.id === id)
  ui('revoke', { study, id, expected: 'active', grant: row.grants[0].id })
  assert.equal(activeContext(aa), false)
  assert.equal(activeContext(bb), true)
  assert.equal(a.run({ action: 'get', id }).ok, false)
})

test('只有研究者本轮明确委托才能创建和选择课题、增补页面，旧文、路径和权限不进入模型', (t) => {
  const { ui, chat } = setup(t)
  const a = chat(),
    b = chat()
  const create = { action: 'createStudy', name: '联合研究' }
  assert.equal(a.run(create, '随便说两句').ok, false)
  assert.equal(a.run({ ...create, actor: 'manual' }, '创建课题联合研究').ok, false)
  assert.equal(a.run(create, '创建课题联合研究').ok, true)
  const study = ui('list', { chat: a.id }).current
  assert.ok(study)
  assert.equal(b.run({ action: 'selectStudy', name: '联合研究' }, '选择课题联合研究').ok, false)
  ui('linkChat', { study, chat: b.id, linked: true })
  assert.equal(b.run({ action: 'selectStudy', name: '联合研究' }, '选择课题联合研究').ok, true)
  const createPage = { action: 'newPage', title: '工作方案', text: '先验证假设' }
  const add = a.run(createPage, '新建笔记工作方案，先验证假设')
  assert.equal(add.ok, true)
  const page = ui('list', { study }).pages[0]
  const updated = ui('savePage', {
    study,
    id: page.id,
    title: page.title,
    revision: 1,
    body: doc('NEVER_VISIBLE'),
    links: [{ type: 'file', path: '/home/hidden/private.bin' }],
  })
  const append = { action: 'appendPage', text: '另设对照' }
  const prompt = '请向当前笔记追加另设对照，只追加这段，不要创建新笔记，不要访问文件。'
  assert.equal(a.run(append, prompt).ok, false)
  const target = { study, page: page.id, revision: updated.revision }
  const ctx = prepareContext(
    { provider: 'openai', model: 'gpt-5.4-mini', conversationId: a.id, studyTarget: target },
    'account',
  )
  assert.equal(a.run(append, prompt, ctx, { exposed: true }).ok, false)
  assert.equal(a.run({ ...append, confirm: true }, prompt, ctx).ok, false)
  for (const refusal of [
    '别往笔记追加内容',
    '只说明如何追加，不要实际修改笔记',
    '不要创建页面，也不要往当前页追加',
    '不要新建或追加笔记',
    '追加内容之前先不要写入',
  ]) {
    assert.equal(a.run(append, refusal, ctx).ok, false, refusal)
  }
  const result = a.run(append, prompt, ctx)
  assert.equal(result.ok, true)
  assert(!/NEVER_VISIBLE|private|工作方案/.test(JSON.stringify([ctx.layers, result])))
  const v = ui('page', { study, id: page.id })
  assert.equal(v.history.length, 3)
  assert.equal(v.page.author, 'model')
  assert.equal(v.page.body.content[1].content[0].text, '另设对照')
  assert.equal(v.page.links[0].path, '/home/hidden/private.bin')
  assert.equal(a.run({ action: 'confirm', id: page.id }, '确认').ok, false)
})

test('同一对话切换工作课题后不自动引用其他课题的原话或依赖它的问答', (t) => {
  const { ui, chat } = setup(t)
  const a = chat(),
    one = ui('createStudy', { name: '一' }).id,
    two = ui('createStudy', { name: '二' }).id
  ui('selectStudy', { study: one, chat: a.id })
  const original = a.run(
    { action: 'write', items: [{ kind: 'condition', text: '课题一专用' }] },
    '课题一专用',
  ).records[0]
  assert.ok(a.run({ action: 'get', id: original.id }).ok)
  const ctx = a.context()
  remember(ctx, ['检查限定条件'], '原方案只在课题一使用')
  ui('selectStudy', { study: two, chat: a.id })
  assert.equal(a.run({ action: 'get', id: original.id }).ok, false)
  assert.doesNotMatch(JSON.stringify(a.context()), /课题一专用|原方案只在课题一使用/)
  assert.equal(
    a.run(
      { action: 'write', items: [{ kind: 'condition', text: '新条件', replaces: original.id }] },
      '新条件',
    ).ok,
    false,
  )
  ui('selectStudy', { study: one, chat: a.id })
  assert.equal(a.run({ action: 'get', id: original.id }).items[0].text, '课题一专用')
})

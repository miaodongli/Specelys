import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import {
  library,
  prepareContext,
  remember,
  researchCall,
  researchEvidence,
  activeContext,
} from '../agent/library.mjs'
import { receipt } from '../agent/contract.mjs'

const account = 'fixture-one'
const choice = { provider: 'openai', model: 'gpt-5.4-mini' }
function setup(t) {
  const parent = realpathSync(tmpdir()),
    home = mkdtempSync(join(parent, 'sps-research-'))
  const old = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = old
    assert.equal(dirname(realpathSync(home)), parent)
    rmSync(home, { recursive: true })
  })
  const project = (name) => {
    const path = join(home, name)
    mkdirSync(path)
    return library({ action: 'addProject', path }).id
  }
  function chat(
    projectId = '',
    text = '这批的目的是判断合成材料的稳定性。甲是对照。乙可能更稳定。',
  ) {
    const id = crypto.randomUUID()
    const data = { ...choice, projectId, conversationId: id }
    library({
      action: 'saveChat',
      chat: { ...choice, id, projectId, updated: 1, messages: [{ role: 'you', text }] },
    })
    const ui = (op = 'view', args = {}, identity = account) => {
      const base = { ...data, action: 'research' }
      const epoch =
        op !== 'view' ? library({ ...base, op: 'view' }, identity).session.epoch : undefined
      return library({ ...base, op, epoch, ...args }, identity)
    }
    const context = (state, identity = account) => prepareContext({ ...data, state }, identity)
    const run = (args, active = { prompts: [text] }, ctx = context(active.state)) =>
      researchCall(ctx, active, args)
    const write = (...items) => run({ action: 'write', items })
    const get = (id) => run({ action: 'get', id })
    const edit = (n, op, args = {}) => ui(op, { id: n.id, expected: n.status, ...args })
    return { id, projectId, context, ui, run, write, get, edit, data }
  }
  return { project, chat, home }
}
test('记录只接受本轮原话，假设、推测和人工确认各有来源，禁止模型授权或冒名', (t) => {
  const { chat } = setup(t),
    c = chat()
  const a = c.write(
    { kind: 'purpose', text: '目的是判断合成材料的稳定性' },
    { kind: 'identity', text: '甲是对照' },
    { kind: 'hypothesis', text: '乙可能更稳定' },
    { kind: 'inference', text: '需要排除批次差异' },
  )
  assert.equal(a.ok, true)
  assert.deepEqual(
    a.records.map((x) => [x.source, x.status]),
    [
      ['researcher', 'active'],
      ['researcher', 'active'],
      ['researcher', 'pending'],
      ['model', 'pending'],
    ],
  )
  const guess = a.records[3]
  for (const extras of [
    { status: 'confirmed' },
    { source: 'plugin' },
    { grant: true },
    { chat: c.id },
  ]) {
    assert.equal(c.write({ kind: 'inference', text: '伪装', ...extras }).ok, false)
  }
  for (const action of ['grant', 'archive', 'confirm', 'delete', 'link'])
    assert.equal(c.run({ action, id: guess.id }).ok, false)
  assert.equal(c.ui().entries.find((n) => n.id === a.records[0].id).at, 0)
  c.edit(guess, 'confirm')
  assert.equal(c.get(guess.id).items[0].status, 'confirmed')
  assert.equal(c.write({ kind: 'identity', text: '甲是对照', replaces: guess.id }).ok, false)
  assert.equal(c.run({ action: 'review', id: guess.id }).ok, false)
  c.edit({ ...guess, status: 'confirmed' }, 'reject', { reason: '未排除湿度影响' })
  assert.equal(c.ui().entries.find((n) => n.id === guess.id).reason, '未排除湿度影响')
  assert.doesNotMatch(JSON.stringify(c.context().layers), /排除批次/)
  assert.equal(c.get(guess.id).items[0].text, undefined)
})
test('同一课题没有读权，项目授权仅给绑定账号模型，独立会话可引用片段，禁止转授和侧查', (t) => {
  const { project, chat } = setup(t),
    p = project('alpha'),
    q = project('beta')
  const a = chat(p),
    b = chat(p),
    other = chat(q),
    free = chat()
  const study = a.ui('createStudy', { name: '超轻材料' }).session.study
  for (const c of [b, other]) c.ui('link', { study })
  const row = a.write({ kind: 'purpose', text: '判断合成材料的稳定性' }).records[0]
  assert.equal(a.ui().studies[0].members.length, 3)
  for (const c of [b, other, free]) assert.equal(c.get(row.id).ok, false)
  a.edit(row, 'grant', { target: { project: p }, mode: 'read' })
  assert.equal(b.get(row.id).items[0].text, '判断合成材料的稳定性')
  assert.equal(b.context().pairs.length, 0)
  assert.deepEqual(b.context(undefined, 'other').layers, {})
  assert.equal(other.get(row.id).ok, false)
  a.edit(row, 'grant', { target: { project: q }, mode: 'discover' })
  assert.deepEqual(other.get(row.id).items, [{ id: row.id, kind: 'purpose', access: 'discover' }])
  assert.deepEqual(other.run({ action: 'list', query: '稳定性' }).items, [])
  assert.throws(() => other.edit(row, 'grant', { target: { chat: free.id }, mode: 'read' }))
  assert.equal(free.get(row.id).ok, false)
  assert.throws(() =>
    a.edit(row, 'grant', { target: { chat: free.id }, mode: 'cite', excerpt: '另一句话' }),
  )
  a.edit(row, 'grant', { target: { chat: free.id }, mode: 'cite', excerpt: '合成材料' })
  assert.equal(free.get(row.id).items[0].text, '合成材料')
  assert.deepEqual(free.run({ action: 'list', query: '稳定性' }).items, [])
  assert.equal(free.context().work, undefined)
  const { grants } = a.ui().entries[0]
  const before = free.context()
  const changed = a.edit(row, 'revoke', { grant: grants.find((g) => g.mode === 'cite').id })
  assert.ok(changed.retire.includes(free.id))
  assert.equal(activeContext(before), false)
  assert.equal(free.get(row.id).ok, false)
  assert.equal(other.get(row.id).ok, true)
  assert.equal(b.get(row.id).ok, true)
  a.ui('archiveStudy', { study, archived: true })
  assert.equal(b.get(row.id).ok, false)
  assert.equal(a.ui().entries.length, 1)
  a.ui('archiveStudy', { study, archived: false })
  assert.equal(b.get(row.id).ok, true)
})
test('身份纠正保留前版，逐级撤销结论与共享。过时会话不能写回，独立修订不影响无关证据', (t) => {
  const { chat } = setup(t),
    a = chat(),
    b = chat()
  const [x, y] = a.write(
    { kind: 'identity', text: '甲是对照' },
    { kind: 'purpose', text: '目的是判断合成材料的稳定性' },
  ).records
  const z = a.write({ kind: 'inference', text: '模型旧结论', refs: [x.id] }).records[0]
  const w = a.write({ kind: 'inference', text: '旧比较', refs: [z.id] }).records[0]
  a.edit(w, 'confirm')
  a.edit({ ...w, status: 'confirmed' }, 'grant', { target: { chat: b.id }, mode: 'read' })
  assert.equal(b.get(w.id).ok, true)
  const old = a.context()
  remember(old, ['先前假设'], '当时回答')
  const active = { prompts: ['纠正一下，甲是处理组。'] }
  const result = a.run(
    { action: 'write', items: [{ kind: 'identity', text: '甲是处理组', replaces: x.id }] },
    active,
    old,
  )
  assert.ok(result.ok)
  remember(old, ['不要恢复'], '旧回执')
  const records = a.ui().entries
  assert.equal(records.find((n) => n.id === result.records[0].id).previous, x.id)
  assert.equal(records.find((n) => n.id === x.id).status, 'superseded')
  assert.equal(records.find((n) => n.id === y.id).status, 'active')
  for (const item of [z, w]) assert.equal(records.find((n) => n.id === item.id).status, 'review')
  assert.equal(b.get(w.id).ok, false)
  const now = a.context()
  assert.equal(now.pairs.length, 0)
  assert.doesNotMatch(JSON.stringify(now.layers), /旧结论|旧比较|甲是对照/)
  assert.match(JSON.stringify(now.layers), /甲是处理组/)
})
test('工程版本变化先待核验，插件确认后 A 持续有效，B 与比较失效，关闭和同名重开不复活', (t) => {
  const { chat, project } = setup(t),
    a = chat(project('board'))
  const doc = crypto.randomUUID(),
    plugin = 'lab'
  const board = (version, document = doc) => ({ plugins: [{ id: plugin, version, document }] })
  const read = (version, B) => {
    const out = receipt(
      {
        ok: true,
        code: 'ok',
        mode: 'read',
        operation: 'read',
        version,
        data: {
          versions: [
            { id: 'A', revision: 1 },
            { id: 'B', revision: B },
          ],
          raw: 'SECRET_SOURCE',
          summary: 'PRIVATE',
        },
      },
      { tool: 'plugin_call', args: { plugin, operation: 'read' } },
    )
    return researchEvidence(a.context(board(version)), board(version), plugin, out)
  }
  const [x, y] = read(1, 1)
  const comparison = a.run(
    { action: 'write', items: [{ kind: 'inference', text: '两组差异待复核', refs: [x.id, y.id] }] },
    { state: board(1), prompts: [] },
  ).records[0]
  const list = (state) => a.run({ action: 'list' }, { state, prompts: [] }).items
  assert.equal(list(board(2)).find((n) => n.id === x.id).validity, 'unverified')
  const [x2, y2] = read(2, 2)
  assert.equal(x2.id, x.id)
  assert.notEqual(y.id, y2.id)
  const fresh = list(board(2))
  assert.ok(fresh.find((n) => n.id === x.id).text)
  for (const id of [y.id, comparison.id])
    assert.equal(fresh.find((n) => n.id === id).validity, 'stale')
  for (const state of [undefined, board(2, crypto.randomUUID())]) {
    assert.ok(list(state).every((n) => n.validity === 'unavailable' && !n.text))
  }
  assert.doesNotMatch(JSON.stringify(a.ui()), /SECRET_SOURCE|PRIVATE/)
})

test('一处错误不回滚同批有效修订。转述保持模型来源，明确确认不可替换，间接依赖转入复核', (t) => {
  const { chat } = setup(t),
    a = chat()
  const [first, h, related] = a.write(
    { kind: 'identity', text: '甲是对照' },
    { kind: 'hypothesis', text: '乙可能更稳定' },
    { kind: 'inference', text: '对照预测' },
  ).records
  const outcome = a.run(
    {
      action: 'write',
      items: [
        { kind: 'identity', text: '乙才是对照', replaces: first.id, refs: [first.id] },
        { kind: 'hypothesis', text: '处理组可能更稳定', replaces: h.id },
        { kind: 'identity', text: '无效编号', replaces: 'not-a-record' },
        { kind: 'purpose', text: '不能假冒用户', source: 'researcher' },
      ],
    },
    { prompts: ['更正，乙才是对照。'] },
  )
  assert.equal(outcome.ok, true)
  assert.equal(outcome.code, 'partial_write')
  assert.deepEqual(outcome.declined, [2, 3])
  assert.equal(outcome.records.length, 2)
  assert.equal(outcome.records[1].source, 'model')
  assert.equal(outcome.records[1].status, 'pending')
  assert.equal(a.get(first.id).items[0].status, 'superseded')
  assert.equal(a.get(h.id).items[0].status, 'review')
  assert.equal(a.get(related.id).items[0].status, 'review')
  assert.equal(a.ui().entries.length, 5)
  assert.doesNotMatch(JSON.stringify(a.context().layers), /甲是对照|乙可能更稳定|不能假冒用户/)
  a.edit(outcome.records[0], 'confirm')
  assert.equal(
    a.write({ kind: 'identity', text: '甲是对照', replaces: outcome.records[0].id }).ok,
    false,
  )
})
test('受保护的标头、数据行、伪装字段和文件表示无法从研究入口进入上下文', (t) => {
  const { chat } = setup(t),
    c = chat()
  for (const text of [
    'Wavenumber (cm-1),Absorbance',
    '##TITLE=private',
    '[Data]',
    '[1,2,3,4,5,6,7]',
    '2.1,3.2\n5.6,6.7',
    'points: [7,8,9]',
    'data:image/png;base64,YWJj',
    '/home/owner/raw',
    'D:\\folder\\sample',
    'A'.repeat(160),
  ]) {
    assert.equal(c.write({ kind: 'purpose', text }).ok, false, text)
    assert.throws(() => c.ui('add', { kind: 'condition', text }))
  }
  assert.equal(c.ui().entries.length, 0)
  assert.equal(c.write({ kind: 'condition', text: '温度是 23 °C，保持 72 小时。' }).ok, true)
})

test('复合条件允许局部纠正，温度和样品从原话保留。拒绝自造片段，授权和旧时长均不沿用', (t) => {
  const { chat } = setup(t),
    input = '蓝组是 20 °C 对照，白组是 30 °C 实验组，时长统一为 72 小时。'
  const a = chat('', input),
    b = chat()
  const old = a.write({ kind: 'condition', text: input }).records[0]
  a.edit(old, 'grant', { mode: 'read', target: { chat: b.id } })
  const correction = '时长统一为 96 小时'
  const fix = (keep) =>
    a.run(
      { action: 'write', items: [{ kind: 'condition', text: correction, replaces: old.id, keep }] },
      { prompts: [correction] },
    )
  assert.equal(fix(['蓝组是 77 °C 对照']).ok, false)
  assert.equal(b.get(old.id).ok, true)
  const outcome = fix(['蓝组是 20 °C 对照', '白组是 30 °C 实验组'])
  assert.equal(outcome.records[0].kept.length, 2)
  const now = JSON.stringify(a.context().layers)
  for (const key of ['20 °C', '30 °C', '96 小时']) assert.ok(now.includes(key))
  assert.ok(!now.includes('72 小时'))
  assert.equal(b.get(old.id).ok, false)
  for (const id of outcome.records[0].kept) {
    assert.equal(b.get(id).ok, false)
    const kept = a.ui().entries.find((n) => n.id === id)
    assert.equal(kept.source, 'researcher')
    assert.equal(kept.at, 0)
    assert.equal(kept.previous, old.id)
    assert.deepEqual(kept.grants, [])
  }
})
test('研究生命周期与记忆开关独立。归档、暂停和结束都阻止恢复，删除保留本机聊天但撤销外借', (t) => {
  const { chat } = setup(t),
    c = chat(),
    borrower = chat()
  const row = c.write({ kind: 'identity', text: '甲是对照' }).records[0]
  c.edit(row, 'grant', { target: { chat: borrower.id }, mode: 'read' })
  for (const phase of ['paused', 'ended', 'archived']) {
    remember(c.context(), ['old'], 'old reply')
    c.ui('phase', { phase })
    assert.equal(c.get(row.id).ok, false)
    assert.equal(c.write({ kind: 'task', text: '新的资料' }).ok, false)
    assert.equal(c.context().pairs.length, 0)
    assert.deepEqual(c.context().layers, { phase })
    assert.equal(borrower.get(row.id).ok, false)
    c.ui('phase', { phase: 'active' })
    assert.equal(c.get(row.id).ok, true)
    assert.equal(borrower.get(row.id).ok, true)
  }
  c.ui('enable', { enabled: false })
  assert.equal(c.context().layers.phase, 'disabled')
  c.ui('enable', { enabled: true })
  assert.equal(c.get(row.id).ok, true)
  c.edit(row, 'delete')
  assert.equal(c.get(row.id).ok, false)
  assert.equal(borrower.get(row.id).ok, false)
  assert.equal(c.ui().entries.length, 0)
  assert.equal(library({ action: 'readChat', id: c.id }).messages.length, 1)
})

test('助手只能就可见的记录提议关联。本机决定课题，不回传标题，不增加读取权限或转授能力', (t) => {
  const { chat, project } = setup(t),
    a = chat(project('A')),
    b = chat(project('B'))
  const study = a.ui('createStudy', { name: 'LOCAL_ONLY_STUDY' }).session.study
  const note = a.write({ kind: 'purpose', text: '判断合成材料的稳定性' }).records[0]
  const suggest = () => b.run({ action: 'suggest', id: note.id })
  assert.equal(suggest().ok, false)
  a.edit(note, 'grant', { mode: 'discover', target: { chat: b.id } })
  assert.deepEqual(suggest(), { ok: true, suggested: true })
  assert.equal(b.ui().session.study, null)
  assert.deepEqual(
    b.ui().suggestions.map((x) => [x.note, x.study]),
    [[note.id, study]],
  )
  assert.doesNotMatch(JSON.stringify(b.context().layers), /LOCAL_ONLY_STUDY|合成材料/)
  b.ui('link', { study })
  assert.equal(b.get(note.id).items[0].text, undefined)
  assert.equal(b.ui().suggestions.length, 0)
  b.ui('link', { study: null })
  b.ui('dismiss', { note: note.id })
  assert.equal(b.ui().suggestions.length, 0)
  assert.ok(suggest().ok)
  a.edit(note, 'revoke', { grant: a.ui().entries[0].grants[0].id })
  assert.equal(b.ui().suggestions.length, 0)
  assert.equal(suggest().ok, false)
})
test('新增手工笔记、课题不打断会话，关闭长期记忆仍可续聊，主动清空仍生效', (t) => {
  const c = setup(t).chat()
  const ctx = c.context()
  remember(ctx, ['不要调整前景'], '接下来调整远景')
  for (const change of [
    c.ui('add', { kind: 'task', text: '本机记录', localOnly: true }),
    c.ui('createStudy', { name: '演示课题' }),
  ]) {
    assert.deepEqual(change.retire, [])
    assert.equal(change.session.epoch, ctx.research.epoch)
  }
  assert.ok(activeContext(ctx))
  c.ui('enable', { enabled: false })
  remember(c.context(), ['继续'], '这是第二轮')
  assert.deepEqual(
    c.context().pairs.map((p) => p.answer),
    ['接下来调整远景', '这是第二轮'],
  )
  c.ui('forget')
  assert.deepEqual(c.context().pairs, [])
})

test('长会话按预算选取交流，更多记录按需分页，工程身份或版本改变不重放依赖旧现场的回答', (t) => {
  const { chat } = setup(t),
    a = chat()
  const anchors = ['purpose', 'identity', 'constraint', 'hypothesis', 'evidence', 'question']
  const first = a.write(...anchors.map((kind) => ({ kind, text: 'anchor-' + kind })))
  assert.equal(first.ok, true)
  for (let i = 0; i < 10; i++) {
    assert.ok(
      a.write(
        ...Array.from({ length: 12 }, (_, k) => ({
          kind: 'condition',
          text: '第 ' + (12 * i + k) + ' 个不同条件',
        })),
      ).ok,
    )
  }
  const ctx = a.context()
  assert.equal(ctx.layers.more, true)
  const layer = JSON.stringify(ctx.layers)
  for (const anchor of anchors) assert.ok(layer.includes('anchor-' + anchor), anchor)
  assert.ok(layer.length < 4200)
  const page = a.run({ action: 'list', kind: 'condition' })
  assert.equal(page.items.length, 12)
  assert.equal(page.nextOffset, 12)
  assert.ok(
    !a
      .run({ action: 'list', offset: 12, kind: 'condition' })
      .items.some((item) => page.items.find((x) => x.id === item.id)),
  )
  assert.ok(a.run({ action: 'list', query: '第 2 个不同条件' }).items.length === 1)
  const doc = crypto.randomUUID()
  const board = (version, document = doc) => ({ plugins: [{ id: 'lab', version, document }] })
  const current = a.context(board(5))
  for (let i = 0; i < 40; i++) remember(current, ['问题' + i], '答' + i + '。'.repeat(1100), false)
  assert.equal(a.context(board(5)).pairs.length, 40)
  for (let i = 40; i < 100; i++)
    remember(current, ['问题' + i], '答' + i + '。'.repeat(1100), false)
  assert.ok(a.context(board(5)).pairs.length < 100)
  assert.equal(a.context(board(5)).pairs.at(-1).prompts[0], '问题99')
  const reduced = prepareContext({ ...a.data, state: board(5) }, account, 32000)
  assert.ok(reduced.pairs.length > 0 && reduced.pairs.length < a.context(board(5)).pairs.length)
  assert.equal(reduced.pairs.at(-1).prompts[0], '问题99')
  for (const state of [board(6), board(5, crypto.randomUUID()), undefined])
    assert.equal(a.context(state).pairs.length, 0)
})

test('本机独立保存不等于向模型开放。只授权一项派生量，不继承到另一账号、修订或新会话', (t) => {
  const { chat, project } = setup(t)
  const p = project('sample'),
    a = chat(p),
    b = chat(p)
  const local = a.ui('add', { kind: 'condition', text: 'LOCAL_NOTE_33', localOnly: true })
    .entries[0]
  assert.ok(local.local)
  assert.equal(a.get(local.id).ok, false)
  assert.throws(() => a.ui('add', { kind: 'field', text: 'a=1,b=2' }))
  const field = a.ui('add', { kind: 'field', text: '变化率 = 4.2 %' }).entries[0]
  assert.equal(field.local, true)
  assert.equal(a.get(field.id).ok, false)
  assert.deepEqual(a.context().layers, {})
  a.edit(field, 'grant', { target: { chat: a.id }, mode: 'read' })
  assert.equal(a.get(field.id).items[0].text, field.text)
  assert.ok(!JSON.stringify(a.context().layers).includes('4.2'))
  assert.deepEqual(b.context().layers, {})
  assert.deepEqual(a.context(undefined, 'second-key').layers, {})
  a.edit(field, 'correct', { text: '变化率 = 5.2 %' })
  assert.equal(a.get(field.id).ok, false)
  assert.ok(a.ui().entries[0].local)
  assert.deepEqual(a.context().layers, {})
  assert.ok(!a.write({ kind: 'field', text: '变化率 = 6.2 %' }).ok)
})

test('普通网页链接和工作副本链接可以恢复，分支按原始问题位置匹配，跳过受限回答形成的空缺', (t) => {
  const { chat } = setup(t),
    c = chat('', '写一份文件')
  const data = library({ action: 'readChat', id: c.id })
  const save = () => library({ action: 'saveChat', chat: data })
  const answer = '[说明](https://example.com/ok) [文件](sandbox:/work/demo.py)'
  remember(c.context(), ['写一份文件'], answer)
  data.messages.push({ role: 'agent', text: answer }, { role: 'you', text: '第二个问题' })
  save()
  remember(c.context(), ['第二个问题'], '受限字段不应恢复', false, { skip: true })
  data.messages.push({ role: 'agent', text: '受限字段不应恢复' }, { role: 'you', text: '分支起点' })
  save()
  const branch = library({ action: 'forkChat', id: c.id, index: 4, length: 5, ...choice })
  const ctx = prepareContext({ ...c.data, conversationId: branch.id }, account)
  assert.deepEqual(
    ctx.pairs.map((x) => x.answer),
    [answer],
  )
  for (const sensitive of [
    'D:\\research\\x',
    'file:///private/result',
    '/home/research/file',
    'C:/source.csv',
  ]) {
    remember(c.context(), ['受限路径'], sensitive)
    assert.deepEqual(
      c.context().pairs.map((x) => x.answer),
      [answer],
    )
  }
})

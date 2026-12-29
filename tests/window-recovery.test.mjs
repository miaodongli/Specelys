import { Session } from '../agent/session.mjs'
import { library, prepareContext, remember, beginRun, checkpoint } from '../agent/library.mjs'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { join } from 'node:path'
// Exercise the real session, database, handler and Core history injection boundary.
// Only the App Server transport and workbench are simulated.
class Dummy extends EventEmitter {
  log = []
  sent = []
  async start() {}
  stop() {}
  send(r) {
    this.sent.push(r)
  }
  async rpc(m, p) {
    this.log.push({ m, p })
    if (m === 'thread/start')
      return {
        thread: { id: 'local' },
        modelProvider: p.modelProvider,
        model: p.model,
        sandbox: { type: 'workspaceWrite', networkAccess: false },
      }
    if (m === 'thread/inject_items') return {}
    if (m === 'turn/start') return { turn: { id: randomUUID() } }
    throw Error('unexpected RPC ' + m)
  }
}
for (const lookup of [false, true])
  test('冷启动恢复五轮合成绘图，空的研究查询=' + lookup, async (t) => {
    const parent = realpathSync(tmpdir()),
      previous = process.env.HOME
    const home = mkdtempSync(join(parent, 'sps-window-cold-'))
    process.env.HOME = home
    t.after(() => {
      process.env.HOME = previous
      assert.equal(realpathSync(home), home)
      rmSync(home, { recursive: true })
    })
    const chat = {
      id: randomUUID(),
      projectId: '',
      provider: 'openai',
      model: 'gpt-6.3-astra',
      updated: Date.now(),
      messages: [],
    }
    const doc = randomUUID()
    const state = (v, document = doc) => ({
      plugins: [
        {
          id: 'sketch',
          name: '画板',
          generation: 'a'.repeat(32),
          ...(v === null ? {} : { document, version: v }),
        },
      ],
    })
    const req = {
      provider: chat.provider,
      model: chat.model,
      conversationId: chat.id,
      projectId: '',
    }
    const ctx = (st) => prepareContext({ ...req, state: st }, 'fake-local')
    const emit = []
    let rt
    const makeSession = () =>
      new Session(
        (x) => emit.push(x),
        () => (rt = new Dummy()),
      )
    let s = makeSession()
    const save = (role, text) => {
      chat.messages.push({ role, text })
      library({ action: 'saveChat', chat })
    }
    const turn = async (text, st) => {
      save('you', text)
      await s.turn({ ...req, text, state: st, key: 'sps-local-fixture' }, ctx(st))
    }
    const call = (tool, args) => s.event({ kind: 'tool', id: randomUUID(), tool, args })
    const action = (end, op, ok = true) => {
      call('plugin_call', { plugin: 'sketch', operation: op })
      let { id, kind } = emit.at(-1)
      assert.equal(kind, 'call')
      s.report({
        id,
        result: !ok
          ? { ok: false, code: 'invalid', operation: op }
          : {
              ok: true,
              code: 'ok',
              operation: op,
              version: end,
              board: state(end),
              ...(op === 'inspect' ? { mode: 'read', data: { section: 'summary', total: 0 } } : {}),
            },
      })
      assert.equal(rt.sent.at(-1).result.success, ok)
    }
    const reply = (answer) => {
      s.thread.finish('answer', answer)
      assert.equal(emit.at(-1).kind, 'answer')
      save('agent', answer)
    }
    await turn('准备测试画板', state(null))
    reply('请说明构图要求')
    await turn('继续画板测试', state(null))
    if (lookup) {
      call('research', { action: 'list' })
      const report = JSON.parse(rt.sent.at(-1).result.contentItems[0].text)
      assert(report.ok && report.items.length === 0)
    }
    action(0, 'inspect')
    reply('请给我一个提示')
    await turn('先画原图', state(0))
    action(5, 'edit')
    call('window_task', { action: 'finish' })
    reply('原图已完成')
    await turn('真不错', state(5))
    reply('可以继续改')
    s.close()
    s = makeSession()
    await turn('让曲线变成山水', state(5))
    const initialPlan = s.active.task?.initialRequest
    for (let i = 0; i < 32; i++) action(5, 'inspect')
    for (let v = 6; v <= 15; v++) action(v, 'edit')
    for (let i = 0; i < 4; i++) action(15, 'edit', false)
    reply('画好了，孤舟和远山')
    s.close()
    const keys = []
    for (const [label, st] of [
      ['before', state(5)],
      ['after', state(15)],
      ['reloaded', state(null)],
      ['new', state(0, randomUUID())],
    ]) {
      const p = ctx(st)
      const scope = JSON.stringify(p.pairs)
      keys.push([
        label,
        p.pairs.length,
        scope.includes('孤舟'),
        p.window.task?.lastSuccess?.version ?? null,
      ])
    }
    s = makeSession()
    await turn('上次完成了什么？', state(null))
    const injected = rt.log.find((r) => r.m === 'thread/inject_items')?.p?.items || []
    const replay = injected.map((x) => x.content[0].text)
    const latest = JSON.parse(rt.log.find((r) => r.m === 'turn/start').p.input[0].text)
    t.diagnostic(JSON.stringify({ lookup, initialPlan, keys, replayed: replay.length / 2 }))
    s.close()
    assert.deepEqual(
      keys.map(([, n]) => n),
      [5, 5, 5, 5],
    )
    assert.equal(replay.length, 10)
    assert.equal(replay.filter((v) => v.includes('孤舟')).length, 1)
    assert.equal(latest.context.task?.lastSuccess?.version, 15)
    assert.equal(latest.context.task?.completed, 42)
    assert.equal(latest.context.task?.failed, 4)
    assert.equal(latest.context.task?.lastSuccess?.validity, 'unavailable')
    assert.equal(initialPlan, '让曲线变成山水')
  })

import { DatabaseSync } from 'node:sqlite'
function fresh(t) {
  const previous = process.env.HOME
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'sps-window-audit-'))
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = previous
    assert.equal(realpathSync(home), home)
    rmSync(home, { recursive: true })
  })
  const chat = {
    id: randomUUID(),
    projectId: '',
    model: 'demo',
    provider: 'openai',
    updated: Date.now(),
    messages: [{ role: 'you', text: '第一项约束必须保留', attempt: randomUUID() }],
  }
  const save = () => library({ action: 'saveChat', chat })
  save()
  const ctx = (cap, account = 'demo') =>
    prepareContext({ ...chat, conversationId: chat.id }, account, cap)
  const display = () => library({ action: 'readChat', id: chat.id })
  const stats = () => library({ action: 'windowStatus', ...chat }, 'demo')
  return { chat, ctx, save, stats, display, home }
}
test('重试不能重复执行同一已落盘请求。回复落盘与浏览器断开竞争时只补回一个气泡', (t) => {
  const { ctx, chat, stats, display, save } = fresh(t)
  const w = ctx()
  const { attempt, text } = chat.messages[0]
  beginRun(w, attempt, true)
  const run = { turnProgress: { completed: 2, failed: 1 }, unconfirmed: 1 }
  checkpoint(w, run)
  assert.equal(stats().last.pending, 1)
  assert.throws(() => beginRun(ctx(), attempt, true), /已提交/)
  remember(w, [text], '已完成', true, { run: { ...run, unconfirmed: 0 } })
  assert.equal(display().messages.length, 2)
  assert.equal(display().messages.length, 2)
  assert.equal(stats().turns, 1)
  assert.equal(stats().last.state, 'complete')
  assert.throws(() => beginRun(ctx(), attempt, true))
  assert.throws(save, /已有其他修改/)
})
test('相同窗口旧头不能追加。终止时保留未核实计数，下一轮只提供提示', (t) => {
  const { ctx, chat } = fresh(t)
  const c = ctx(),
    other = ctx()
  beginRun(c, chat.messages[0].attempt, true)
  assert.throws(() => beginRun(other, randomUUID(), true))
  checkpoint(c, { turnProgress: { completed: 4, failed: 1 }, unconfirmed: 1 }, 'interrupted')
  const next = ctx()
  assert.deepEqual(next.layers.interruption, {
    state: 'verify',
    completed: 4,
    failed: 1,
    unconfirmed: true,
  })
  assert.deepEqual(next.pairs, [])
  assert.deepEqual(ctx(undefined, 'another-account').pairs, [])
  assert.equal(ctx(undefined, 'another-account').layers.interruption, undefined)
})
test('模型从 14% 降到 4% 不清空窗口估计，用量、估算与重建分别记录', (t) => {
  const { ctx, stats, chat, save } = fresh(t)
  for (const [i, used] of [35840, 12159].entries()) {
    if (i) {
      chat.messages.push({ role: 'you', text: '接着核对', attempt: randomUUID() })
      save()
    }
    const c = ctx(),
      u = chat.messages.at(-1)
    beginRun(c, u.attempt, true)
    remember(c, [u.text], i ? '继续' : '图文记录。'.repeat(5600), true, {
      run: { usage: { used, estimated: false, capacity: 256000, phase: 'ready' } },
    })
    const m = stats()
    assert(m.used > 35000 && m.used < 38000)
    assert.equal(m.model.used, used)
    assert.equal(m.estimated, true)
    assert.equal(m.turns, i + 1)
    assert(m.rebuilt > 0)
    assert.equal(m.compacted, undefined)
  }
})
test('256K 窗口整理保留早期限制，冷启动不重复压缩，小窗口不会截短源历史', (t) => {
  const { ctx, stats, chat, home, display } = fresh(t)
  const first = ctx()
  for (let i = 0; i < 12; i++) {
    const answer = '第' + i + '次编辑，' + '保留普通说明。'.repeat(2370)
    remember(first, [i ? '测试问题' + i : chat.messages[0].text], answer, true)
  }
  const a = stats(),
    b = ctx(32000),
    c = ctx()
  assert(a.compacted > 0)
  assert.equal(a.turns, 12)
  assert(a.used < 230400)
  assert.equal(stats().compacted, a.compacted)
  assert(b.pairs.length < c.pairs.length)
  assert.equal(b.window.usage.used, c.window.usage.used)
  assert.match(JSON.stringify(c.pairs), /第一项约束必须保留/)
  assert.match(JSON.stringify(c.pairs), /测试问题11/)
  assert.equal(display().messages.length, 1)
  const db = new DatabaseSync(join(home, '.specelys', 'library.sqlite'), { readOnly: true })
  assert.equal(db.prepare('select count(*) n from window_turns').get().n, 12)
  assert.equal(db.prepare('select count(*) n from window_folds').get().n, 1)
  db.close()
})

test('切回供应商后重新核验连接账号。替换后的账号不能借模型切换接走窗口', (t) => {
  const { ctx, save, chat } = fresh(t)
  const select = (provider, model) => {
    Object.assign(chat, { provider, model })
    chat.messages.push({ role: 'boundary', text: '切换模型' }, { role: 'you', text: '继续' })
    save()
  }
  remember(ctx(), [chat.messages[0].text], 'FROM_ONE')
  select('deepseek', 'deepseek-flash')
  const b = ctx(undefined, 'account-B')
  assert.equal(b.pairs[0].answer, 'FROM_ONE')
  remember(b, ['继续'], 'FROM_TWO')
  select('openai', 'demo')
  assert.deepEqual(ctx(undefined, 'other-openai').pairs, [])
  assert.deepEqual(
    ctx().pairs.map((p) => p.answer),
    ['FROM_ONE', 'FROM_TWO'],
  )
  select('deepseek', 'deepseek-pro')
  assert.deepEqual(ctx(undefined, 'other-deepseek').pairs, [])
  assert.equal(ctx(undefined, 'account-B').pairs.length, 2)
})

test('窗口整理失败整笔回滚，重试后仅一次，旧摘要不保留已撤销的来源', (t) => {
  const { chat, home, ctx, stats } = fresh(t)
  const ui = (op, args = {}) =>
    library(
      {
        action: 'research',
        op,
        conversationId: chat.id,
        provider: chat.provider,
        model: chat.model,
        projectId: '',
        epoch: ctx().research.epoch,
        ...args,
      },
      'demo',
    )
  const note = ui('add', { kind: 'constraint', text: 'STALE_NOTE_191' }).entries[0]
  const earlier = ctx()
  remember(earlier, ['受限历史'], 'STALE_ANSWER_191', false, {
    basis: { ids: [note.id], study: null },
  })
  const db = new DatabaseSync(join(home, '.specelys', 'library.sqlite'))
  t.after(() => db.close())
  db.exec(
    "CREATE TRIGGER stop_fold BEFORE INSERT ON window_folds BEGIN SELECT RAISE(ABORT,'synthetic-full'); END",
  )
  const long = '只保留边框。'.repeat(1800)
  let i = 1
  for (; i < 25; i++) {
    try {
      remember(ctx(), ['先前必须保留的约束' + i], long, true)
    } catch (e) {
      assert.match(e.message, /synthetic-full/)
      break
    }
  }
  assert(i < 25)
  assert.equal(stats().turns, i)
  assert.equal(stats().compacted, undefined)
  db.exec('DROP TRIGGER stop_fold')
  remember(ctx(), ['先前必须保留的约束' + i], long, true)
  assert.equal(stats().turns, i + 1)
  assert.match(JSON.stringify(ctx().pairs), /STALE_ANSWER_191/)
  ui('withdraw', { id: note.id, expected: note.status })
  assert.doesNotMatch(JSON.stringify(ctx().pairs), /STALE_ANSWER|STALE_NOTE/)
  assert.match(JSON.stringify(ctx().pairs), /先前必须保留/)
  assert.equal(db.prepare('SELECT count(*) n FROM window_folds').get().n, 1)
})

test('小模型按容量临时缩小投影，换回大模型保留决定。切换任务和显式结束优先于旧计划', async (t) => {
  const { startTask, taskCall, publicTask } = await import('../agent/task.mjs')
  const { ctx, chat } = fresh(t)
  const first = chat.messages[0].text
  const active = { task: startTask(null, first), prompts: [first] }
  assert.equal(
    taskCall(active, {
      action: 'update',
      constraints: first,
      plan: '计划先确认布局',
      question: '需要命名吗？',
      next: '等确认后再做',
    }).ok,
    true,
  )
  assert.equal(active.task.completed, 0)
  assert.equal(taskCall(active, { action: 'update', goal: '伪造目标' }).ok, false)
  const task = startTask(active.task, '继续')
  assert.equal(task.initialRequest, first)
  assert.equal(task.latestRequest, '继续')
  assert.equal(task.plan, '计划先确认布局')
  const clean = publicTask(task, { plugins: [] })
  assert.equal(clean.localId, undefined)
  remember(ctx(), [first], '决定保留左侧', true, { task })
  for (let i = 0; i < 10; i++)
    remember(ctx(), ['继续布局' + i], '位置确认。'.repeat(360), true, { task })
  const small = ctx(16000),
    large = ctx()
  assert(small.pairs.length > 0 && small.pairs.length < large.pairs.length)
  assert.match(JSON.stringify(small.pairs), /第一项约束/)
  assert.equal(large.pairs.length, 11)
  assert.equal(small.window.usage.used, large.window.usage.used)
  const done = startTask(task, '结束任务')
  assert.equal(done.status, 'finished')
  const newTask = startTask(done, '只检查色彩')
  assert.equal(newTask.initialRequest, '只检查色彩')
  assert.equal(newTask.plan, undefined)
  assert.equal(startTask({ ...task, completed: 6 }, '换个任务，只做检查').completed, 0)
})

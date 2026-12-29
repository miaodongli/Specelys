// Actual bundled App Server and wire adapters; synthetic users and local providers.
// Never record request bodies, model text, credential values or file contents in logs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { Session } from '../agent/session.mjs'
import { prepareContext, library, researchCall } from '../agent/library.mjs'

const say = (text) => ({
  type: 'message',
  id: 'msg_' + crypto.randomUUID(),
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text }],
})
const call = (name, args) => ({
  type: 'function_call',
  name,
  call_id: 'call_' + crypto.randomUUID(),
  id: 'fc_' + crypto.randomUUID(),
  arguments: JSON.stringify(args),
})
const identity = 'local-test'
async function fixture(t, provider = 'openai') {
  const parent = realpathSync(tmpdir()),
    home = mkdtempSync(join(parent, 'sps-research-core-'))
  const old = { HOME: process.env.HOME, SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL }
  const bodies = [],
    events = [],
    replies = [],
    paths = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (req.headers.authorization !== 'Bearer sps-local-fixture') return res.writeHead(401).end()
    const body = JSON.parse(raw)
    bodies.push(body)
    paths.push(req.url)
    const item = replies.shift()
    if (!item) return res.writeHead(400).end()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const id = 'resp_' + bodies.length
    if (provider === 'glm') {
      const send = (delta, finish_reason) =>
        res.write(
          'data: ' + JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n',
        )
      send({ role: 'assistant', reasoning_content: 'PRIVATE_REASONING_' + id }, null)
      if (item.type === 'function_call') {
        send(
          {
            tool_calls: [
              {
                index: 0,
                id: item.call_id,
                type: 'function',
                function: { name: item.name, arguments: item.arguments },
              },
            ],
          },
          'tool_calls',
        )
      } else send({ content: item.content[0].text }, 'stop')
      res.end('data: [DONE]\n\n')
      return
    }
    const usage = {
      input_tokens: 812,
      output_tokens: 34,
      total_tokens: 846,
      input_tokens_details: { cached_tokens: 24 },
      output_tokens_details: { reasoning_tokens: 0 },
      ...item.testUsage,
    }
    delete item.testUsage
    for (const ev of [
      { type: 'response.created', response: { id, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id, status: 'completed', output: [item], usage } },
    ])
      res.write('data: ' + JSON.stringify(ev) + '\n\n')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.HOME = home
  process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:' + server.address().port
  let pending
  const listen = (event) => {
    events.push(event)
    if (event.kind === 'answer') pending.resolve(event.text)
    if (event.kind === 'error') {
      t.diagnostic(
        JSON.stringify({
          paths,
          sent: bodies.map((b) => ({
            tools: b.tools?.map((x) => x.function?.name || x.name),
            roles: b.messages?.map((m) => m.role),
          })),
          kinds: events.map((e) => e.kind),
        }),
      )
      pending.reject(Error(event.text))
    }
  }
  let session = new Session(listen)
  t.after(() => {
    session.close()
    server.closeAllConnections()
    server.close()
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    assert.equal(dirname(realpathSync(home)), parent)
    rmSync(home, { recursive: true })
  })
  const data = {
    provider,
    model:
      provider === 'openai'
        ? 'gpt-5.4-mini'
        : provider === 'deepseek'
          ? 'deepseek-flash'
          : 'glm-5.4',
    conversationId: crypto.randomUUID(),
    projectId: '',
  }
  const chat = {
    id: data.conversationId,
    projectId: '',
    provider,
    model: data.model,
    messages: [{ role: 'you', text: '本机初始消息' }],
    updated: 1,
  }
  const save = () => library({ action: 'saveChat', chat })
  save()
  const ui = (op = 'view', args = {}) => {
    const base = { action: 'research', ...data }
    const epoch = library({ ...base, op: 'view' }, identity).session.epoch
    return library({ ...base, op, epoch, ...args }, identity)
  }
  const context = (state) => prepareContext({ ...data, state }, identity)
  const start = async (text, state = { plugins: [] }) => {
    pending = Promise.withResolvers()
    const done = pending.promise
    void session
      .turn({ ...data, text, state, key: 'sps-local-fixture' }, context(state))
      .catch(pending.reject)
    return done
  }
  function choose(provider, model) {
    session.close()
    session = new Session(listen)
    Object.assign(chat, { provider, model })
    Object.assign(data, { provider, model })
    chat.messages.push({ role: 'boundary', text: '切换模型' })
    save()
  }
  return {
    get session() {
      return session
    },
    start,
    ui,
    context,
    chat,
    save,
    bodies,
    replies,
    events,
    paths,
    choose,
  }
}

test(
  '任务工具在记忆关闭时可用，保留用户原话和方案，禁止伪造用户约束和操作结果',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t)
    f.ui('enable', { enabled: false })
    f.replies.push(
      call('window_task', {
        action: 'update',
        goal: '调整远景',
        constraints: '别动近景',
        plan: '远处用浅色',
        next: '试第二种构图',
      }),
      call('window_task', { action: 'update', constraints: '伪造授权', completed: '写入成功' }),
      say('好'),
      say('继续'),
    )
    await f.start('调整远景，别动近景')
    assert.ok(f.bodies[0].tools.some((t) => t.name === 'window_task'))
    assert.ok(!f.bodies[0].tools.some((t) => t.name === 'research'))
    f.choose('deepseek', 'deepseek-flash')
    await f.start('第二个')
    const restored = JSON.stringify(f.bodies.at(-1).input)
    for (const value of ['远处用浅色', '别动近景', '试第二种构图'])
      assert.ok(restored.includes(value), value)
    assert.doesNotMatch(restored, /伪造授权|写入成功/)
  },
)

test(
  '真实 Core 中跨供应商往返，共享公开交流而不转移模型私有内容、工具结果或显示历史',
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t, 'deepseek')
    const state = {
      plugins: [{ id: 'layout', name: '布局', document: crypto.randomUUID(), version: 4 }],
    }
    f.chat.messages.push({ role: 'tool', text: 'LOCAL_ARTIFACT_625' })
    f.save()
    f.replies.push(
      call('plugin_call', { plugin: 'layout', operation: 'arrange' }),
      say('方案 PLAN_7122'),
      say('进度 STEP_932'),
      say('接着做'),
    )
    const first = f.start('目标 GOAL_771', state)
    const e = await nextCall(f)
    f.session.report({
      id: e.id,
      result: { ok: true, code: 'ok', version: 4, summary: 'LOCAL_RESULT_773', board: state },
    })
    await first
    f.choose('openai', 'gpt-5.4-mini')
    await f.start('按刚才的方案', state)
    f.choose('deepseek', 'deepseek-flash')
    await f.start('把第二个改一下', state)
    assert.equal(f.bodies.length, 4)
    for (const body of f.bodies.slice(2)) {
      const v = JSON.stringify(body.input)
      assert.match(v, /GOAL_771/)
      assert.match(v, /PLAN_7122/)
      assert.doesNotMatch(
        v,
        /LOCAL_ARTIFACT|LOCAL_RESULT|arrange|function_call_output|reasoning_content/,
      )
    }
    assert.match(JSON.stringify(f.bodies.at(-1).input), /STEP_932/)
  },
)

test('96% 的模型回复在本轮结束时压缩，下一轮不会重复触发', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  f.replies.push(
    {
      ...say('第一轮公开答复'),
      testUsage: { input_tokens: 245730, output_tokens: 30, total_tokens: 245760 },
    },
    say('AFTER_COMPACT_66'),
    say('第二轮公开答复'),
  )
  assert.equal(await f.start('制定下一步计划'), '第一轮公开答复')
  const usage = f.events.filter((e) => e.kind === 'context')
  assert.equal(f.bodies.length, 2)
  assert.equal(usage.filter((e) => e.phase === 'compacting').length, 1)
  assert.ok(usage.some((e) => e.phase === 'pending' && e.used === 245760))
  assert.ok(usage.some((e) => e.phase === 'compacted'))
  assert.equal(await f.start('继续'), '第二轮公开答复')
  assert.equal(f.bodies.length, 3)
  assert.match(JSON.stringify(f.bodies.at(-1).input), /AFTER_COMPACT_66/)
})

test(
  '窗口在 90% 由包内 Core 安排一次压缩，先完成工具调用，压缩后任务仍在',
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t)
    f.replies.push(
      {
        ...call('plugin_call', { plugin: 'shapes', operation: 'inspect' }),
        testUsage: { input_tokens: 230366, output_tokens: 34, total_tokens: 230400 },
      },
      say('COMPACT_TASK_726'),
      say('工具流程结束'),
      say('继续操作'),
    )
    const begin = f.start('只调整远景')
    const action = await nextCall(f)
    f.session.report({ id: action.id, result: { ok: true, code: 'ok', version: 1 } })
    await begin
    const status = f.events.filter((e) => e.kind === 'context')
    t.diagnostic(
      JSON.stringify({ status, events: f.events.map((e) => e.kind), count: f.bodies.length }),
    )
    assert.ok(status.some((e) => e.capacity === 256000 && e.used === 230400))
    assert.equal(status.filter((e) => e.phase === 'compacting').length, 1)
    assert.ok(status.some((e) => e.phase === 'compacted'))
    await f.start('下一步')
    const input = JSON.stringify(f.bodies.at(-1).input)
    assert.match(input, /COMPACT_TASK_726/)
    assert.match(input, /只调整远景/)
    assert.equal(f.bodies.length, 4)
  },
)

test(
  '真实 Core 强制压缩保留原生摘要，撤权重建后实际请求中仅有获准条件、有效依据与未决项',
  { timeout: 35000 },
  async (t) => {
    const f = await fixture(t)
    const fields = [
      ['purpose', 'PURPOSE_71'],
      ['identity', 'CONTROL_42'],
      ['constraint', 'NEVER_EXPORT_86'],
      ['evidence', 'REFERENCE_19'],
      ['question', 'OPEN_91'],
      ['evidence', 'TO_REVIEW_23'],
      ['condition', 'MEMORY_REMOVE_70'],
    ]
    for (const [kind, text] of fields) f.ui('add', { kind, text })
    const all = f.ui().entries
    const past = all.find((x) => x.text === 'TO_REVIEW_23')
    f.ui('review', { id: past.id, expected: past.status })
    f.replies.push(
      say('ANSWER_REMOVE_74'),
      say('COMPACT_REMOVE_55'),
      say('同一线程继续'),
      say('新线程继续'),
    )
    await f.start('USER_REMOVE_60')
    const original = f.session.thread
    assert.equal(f.bodies.length, 1)
    assert.equal(f.ui().usage.input, 812)
    assert.equal(f.ui().usage.cached, 24)
    assert.ok(f.bodies[0].tools.some((x) => x.name === 'research'))
    assert.ok(!f.bodies[0].tools.some((x) => /memor/i.test(x.name)))
    assert.equal(await original.compact(), true)
    assert.ok(f.events.some((e) => e.kind === 'progress' && e.text === '正在整理会话上下文'))
    await f.start('核对摘要')
    assert.equal(f.bodies.length, 3)
    assert.equal(f.session.thread, original)
    assert.ok(JSON.stringify(f.bodies[2]).includes('COMPACT_REMOVE_55'))
    assert.equal(original.usage.inputTokens, 812)
    assert.equal(original.usage.cachedInputTokens, 24)
    const old = all.find((x) => x.text === 'MEMORY_REMOVE_70')
    f.ui('withdraw', { id: old.id, expected: old.status })
    f.chat.messages.push(
      { role: 'you', text: 'USER_REMOVE_60' },
      { role: 'summary', text: 'COMPACT_REMOVE_55' },
      { role: 'agent', text: 'ANSWER_REMOVE_74' },
    )
    f.save()
    await f.start('撤权后继续')
    assert.notEqual(f.session.thread, original)
    assert.equal(f.bodies.length, 4)
    const request = JSON.stringify(f.bodies.at(-1))
    for (const [, token] of fields.slice(0, 5)) assert.ok(request.includes(token), token)
    assert.ok(request.includes(past.id) && request.includes('review'))
    for (const token of [
      'TO_REVIEW_23',
      'MEMORY_REMOVE_70',
      'ANSWER_REMOVE_74',
      'COMPACT_REMOVE_55',
      'USER_REMOVE_60',
      'previous_response_id',
    ])
      assert.ok(!request.includes(token), token)
    assert.equal(library({ action: 'readChat', id: f.chat.id }).messages.length, 4)
    t.diagnostic(
      JSON.stringify({
        paths: f.paths,
        observedCompaction: true,
        retained: 5,
        excluded: 6,
        cacheKeyReplaced: f.bodies[2].prompt_cache_key !== f.bodies[3].prompt_cache_key,
      }),
    )
  },
)

const pause = () => new Promise((resolve) => setTimeout(resolve, 8))
test(
  '连续 20 轮查询和编辑沿用同一 Core，冷启动还记得最初的要求和方案',
  { timeout: 60000 },
  async (t) => {
    const f = await fixture(t)
    const plugin = { id: 'sketch', name: '画板', version: 0, document: crypto.randomUUID() }
    const original = '保持主图不变，只调整远景'
    const plan = '先淡化远景，再微调第二个对象'
    const state = { plugins: [plugin] }
    let first
    for (let i = 0; i < 20; i++) {
      const operation = i % 2 ? 'align' : 'inspect'
      f.replies.push(
        call('plugin_call', { plugin: plugin.id, operation }),
        say(i ? '完成第' + i + '步' : plan),
      )
      const n = f.events.length
      const result = f.start(
        i ? ['继续', '按刚才那个方案', '把第二个改一下'][i % 3] : original,
        state,
      )
      let event
      for (let j = 0; j < 600 && !event; j++) {
        event = f.events.slice(n).find((e) => e.kind === 'call')
        if (!event) await pause()
      }
      assert.ok(event)
      first ??= f.session.thread
      if (i % 2) plugin.version++
      f.session.report({
        id: event.id,
        result: {
          ok: true,
          code: 'ok',
          operation,
          version: plugin.version,
          board: structuredClone(state),
          ...(i % 2 ? {} : { mode: 'read', data: { section: 'summary', total: 2 } }),
        },
      })
      await result
      assert.ok(f.session.thread === first, '插件操作不应杀死运行实例，第 ' + (i + 1) + ' 轮')
      const sent = JSON.stringify(f.bodies.at(-1).input)
      assert.ok(sent.includes(original))
      if (i) assert.ok(sent.includes(plan))
    }
    f.session.resetThread()
    f.replies.push(say('接着做'))
    await f.start('按原计划继续', state)
    const sent = JSON.stringify(f.bodies.at(-1).input)
    assert.ok(sent.includes(original) && sent.includes(plan))
    assert.ok(!sent.includes('function_call_output'))
  },
)
async function nextCall(f) {
  for (let i = 0; i < 750; i++) {
    const found = f.events.find((e) => e.kind === 'call')
    if (found) return found
    await pause()
  }
  throw Error('workbench request missing')
}
for (const provider of ['openai', 'deepseek', 'glm']) {
  test(
    provider + ' 实际出站请求隔离一次授权、旧回答、事件、隐藏推理与模型改写的字段',
    { timeout: 25000 },
    async (t) => {
      const f = await fixture(t, provider)
      const read = call('plugin_call', {
        plugin: 'lab',
        operation: 'read',
        params: { section: 'peaks' },
      })
      const launder = call('research', {
        action: 'write',
        items: [{ kind: 'inference', text: 'PRIVATE_ANSWER_815' }],
      })
      f.replies.push(read, launder, say('PRIVATE_ANSWER_815'), say('正常继续'))
      const state = {
        plugins: [
          {
            id: 'lab',
            name: '计算',
            version: 7,
            document: crypto.randomUUID(),
            current: '已打开 · 版本 7',
          },
        ],
      }
      const running = f.start('本轮显示峰位 TEMP_ONLY_412', state)
      const event = await nextCall(f)
      assert.ok(await f.session.steer('人工变更 NOTICE_641，请读取峰面积', true))
      f.session.report({
        id: event.id,
        result: {
          ok: true,
          code: 'ok',
          mode: 'read',
          operation: 'read',
          version: 7,
          board: state,
          data: {
            section: 'peaks',
            rows: [{ id: 'A', center: 714.5139, area: 881.792, raw: 'RAW_SIGNAL_991' }],
            warnings: ['PRIVATE_HEADER_681'],
          },
        },
      })
      assert.equal(await running, 'PRIVATE_ANSWER_815')
      const sent = JSON.stringify(f.bodies[1])
      assert.ok(sent.includes('714.5139'))
      assert.ok(sent.includes('NOTICE_641') && sent.includes('workbenchEvent'))
      for (const token of [
        'RAW_SIGNAL_991',
        'PRIVATE_HEADER_681',
        '881.792',
        state.plugins[0].document,
      ])
        assert.ok(!sent.includes(token), token)
      assert.ok(JSON.stringify(f.bodies[2]).includes('research_denied'))
      assert.ok(!JSON.stringify(f.ui()).includes('PRIVATE_ANSWER_815'))
      assert.equal(f.session.thread, undefined)
      await f.start('现在只讨论下一步', state)
      const current = JSON.stringify(f.bodies.at(-1))
      for (const token of [
        '714.5139',
        '881.792',
        'NOTICE_641',
        'PRIVATE_ANSWER_815',
        'TEMP_ONLY_412',
        'PRIVATE_REASONING',
        'RAW_SIGNAL_991',
        'PRIVATE_HEADER_681',
        'previous_response_id',
      ])
        assert.ok(!current.includes(token), token)
      if (provider === 'glm') {
        assert.ok(f.paths.every((p) => p.endsWith('/chat/completions')))
        assert.ok(sent.includes('PRIVATE_REASONING'))
      }
      assert.equal(f.bodies.length, 4)
      t.diagnostic(JSON.stringify({ provider, reset: true, wirePaths: f.paths, excluded: 9 }))
    },
  )

  test(
    provider + ' 模拟研究工具在原循环批量记忆、重开、修订及隔离，普通轮无后台推理',
    { timeout: 25000 },
    async (t) => {
      const f = await fixture(t, provider)
      const request = '这项工作要验证稳定性。甲为对照。只作本地计算。'
      const notes = [
        { kind: 'purpose', text: '验证稳定性' },
        { kind: 'identity', text: '甲为对照' },
        { kind: 'constraint', text: '只作本地计算' },
      ]
      f.replies.push(
        call('research', { action: 'write', items: notes }),
        say('已整理'),
        say('已恢复'),
      )
      assert.equal(await f.start(request), '已整理')
      assert.equal(f.bodies.length, 2)
      assert.equal(f.ui().entries.length, 3)
      const row = f.ui().entries.find((e) => e.kind === 'identity')
      f.session.resetThread()
      await f.start('继续')
      const restored = JSON.stringify(f.bodies[2])
      assert.ok(restored.includes(row.id) && restored.includes('甲为对照'))
      assert.equal(f.bodies.length, 3)
      f.replies.push(
        call('research', {
          action: 'write',
          items: [{ kind: 'identity', text: '乙为对照', replaces: row.id }],
        }),
        say('已更正'),
        say('已复核'),
      )
      await f.start('纠正一下，乙为对照。')
      assert.equal(f.ui().entries.find((e) => e.id === row.id).status, 'superseded')
      assert.equal(f.session.thread, undefined)
      await f.start('继续研究')
      assert.equal(f.bodies.length, 6)
      const final = JSON.stringify(f.bodies[5])
      assert.ok(
        final.includes('乙为对照') && final.includes('验证稳定性') && !final.includes('甲为对照'),
      )
    },
  )
}

test('临时授权到期停止等待中的工具，后续轮不再沿用旧字段和会话', { timeout: 20000 }, async (t) => {
  const f = await fixture(t)
  const source = crypto.randomUUID()
  const chat = { ...f.chat, id: source }
  library({ action: 'saveChat', chat })
  const data = {
    action: 'research',
    provider: chat.provider,
    model: chat.model,
    projectId: '',
    conversationId: source,
  }
  const added = library(
    { ...data, op: 'add', kind: 'field', text: 'TTL_ONLY_625 = 37.5 %', epoch: 0 },
    identity,
  )
  const row = added.entries[0]
  library(
    {
      ...data,
      op: 'grant',
      id: row.id,
      expected: row.status,
      epoch: added.session.epoch,
      target: { chat: f.chat.id },
      mode: 'read',
      expires: Date.now() + 3000,
    },
    identity,
  )
  f.replies.push(
    call('research', { action: 'get', id: row.id }),
    call('plugin_discover', {}),
    say('正常'),
  )
  const running = f.start('查获准字段')
  const expected = assert.rejects(running, /到期/)
  const event = await nextCall(f)
  assert.ok(JSON.stringify(f.bodies[1]).includes('TTL_ONLY_625'))
  await expected
  f.session.report({ id: event.id, result: { ok: true, code: 'ok', data: [] } })
  await f.start('独立继续')
  assert.ok(!JSON.stringify(f.bodies.at(-1)).includes('TTL_ONLY_625'))
  assert.equal(f.bodies.length, 3)
})

test(
  '重建后发送到真实 Core 的历史包含绘图方案，空列表不会限制公开问答',
  { timeout: 35000 },
  async (t) => {
    const f = await fixture(t, 'deepseek')
    const state = {
      plugins: [{ id: 'ink', name: '画板', document: crypto.randomUUID(), version: 5 }],
    }
    f.replies.push(
      call('research', { action: 'list' }),
      say('PLAN_stones_25'),
      call('plugin_call', { plugin: 'ink', operation: 'arrange' }),
      say('RESULT_shore_25'),
    )
    await f.start('TASK_lake_25', state)
    const n = f.events.length
    const promise = f.start('按前面的计划继续', state)
    const e = await nextCall({ events: f.events })
    assert(f.events.indexOf(e) >= n)
    state.plugins[0].version = 15
    f.session.report({
      id: e.id,
      result: {
        ok: true,
        version: 15,
        code: 'ok',
        board: structuredClone(state),
        summary: 'LOCAL_RECEIPT',
      },
    })
    await promise
    for (const [provider, model, st] of [
      ['openai', 'gpt-5.4-mini', state],
      ['deepseek', 'deepseek-flash', { plugins: [] }],
    ]) {
      f.choose(provider, model)
      f.replies.push(say('继续'))
      await f.start('核实历史', st)
      const body = JSON.stringify(f.bodies.at(-1).input)
      for (const tag of ['TASK_lake_25', 'PLAN_stones_25', 'RESULT_shore_25'])
        assert.equal(body.split(tag).length - 1, 1, tag)
      assert.doesNotMatch(body, /LOCAL_RECEIPT|function_call_output|PRIVATE_REASONING/)
      assert.ok(!body.includes(state.plugins[0].document))
    }
  },
)
test(
  '普通笔记按来源复核，工程变更不吞掉答复，撤回后保留公开历史',
  { timeout: 25000 },
  async (t) => {
    const f = await fixture(t)
    f.replies.push(say('PUBLIC_PLAN_1901'))
    await f.start('规划面板')
    const note = f.ui('add', { kind: 'constraint', text: 'OWN_NOTE_191' }).entries[0]
    const id = crypto.randomUUID()
    const state = (version) => ({ plugins: [{ id: 'panel', name: '画板', document: id, version }] })
    f.replies.push(
      call('research', { action: 'list' }),
      say('PRIVATE_NOTE_REPLY_191'),
      say('核对结束'),
      say('已撤回'),
    )
    await f.start('核对自己的笔记', state(5))
    f.session.resetThread()
    await f.start('查询仍可用的信息', state(15))
    assert.match(JSON.stringify(f.bodies.at(-1).input), /PRIVATE_NOTE_REPLY_191/)
    f.ui('withdraw', { id: note.id, expected: note.status })
    await f.start('重新核对')
    assert.match(JSON.stringify(f.bodies.at(-1).input), /PUBLIC_PLAN_1901/)
    assert.doesNotMatch(
      JSON.stringify(f.bodies.at(-1).input),
      /PRIVATE_NOTE_REPLY_191|OWN_NOTE_191/,
    )
  },
)

test(
  '带笔记的工具回合撤权后仍能接续公开目标和累计回执，不能恢复混合答复',
  { timeout: 25000 },
  async (t) => {
    const f = await fixture(t)
    const id = crypto.randomUUID()
    const state = (version) => ({
      plugins: [{ id: 'layout', document: id, version, name: '排版' }],
    })
    const edit = async (version, prompt, answer) => {
      const at = f.events.length
      f.replies.push(call('plugin_call', { plugin: 'layout', operation: 'adjust' }), say(answer))
      const done = f.start(prompt, state(version - 1))
      let event
      for (let i = 0; i < 600 && !event; i++) {
        event = f.events.slice(at).find((e) => e.kind === 'call')
        if (!event) await pause()
      }
      assert.ok(event)
      f.session.report({
        id: event.id,
        result: { ok: true, code: 'ok', version, board: state(version) },
      })
      await done
    }
    await edit(1, '先核对版面 PUBLIC_TASK_191', '上方留白 PUBLIC_MARGIN_191')
    const note = f.ui('add', { kind: 'condition', text: 'UNSHARE_NOTE_191' }).entries[0]
    await edit(2, '按待确认条件调整 UNSHARE_REQUEST_191', '条件调整 UNSHARE_REPLY_191')
    f.ui('withdraw', { id: note.id, expected: note.status })
    f.replies.push(say('核对结束'))
    await f.start('继续核对', state(3))
    const input = f.bodies.at(-1).input
    const text = JSON.stringify(input)
    assert.match(text, /PUBLIC_MARGIN_191/)
    assert.match(text, /PUBLIC_TASK_191/)
    assert.doesNotMatch(text, /UNSHARE_|function_call|documentKey|localId|adjust/)
    assert(!text.includes(id))
    const task = JSON.parse(
      input
        .filter((x) => x.role === 'user')
        .at(-1)
        .content.at(-1).text,
    ).context.task
    assert.equal(task.completed, 2)
    assert.equal(task.lastSuccess.version, 2)
    assert.equal(task.lastSuccess.validity, 'stale')
  },
)

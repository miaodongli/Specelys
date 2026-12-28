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
    }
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
  const session = new Session((event) => {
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
  })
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
  return { session, start, ui, context, chat, save, bodies, replies, events, paths }
}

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
  const row = library(
    { ...data, op: 'add', kind: 'field', text: 'TTL_ONLY_625 = 37.5 %', epoch: 0 },
    identity,
  ).entries[0]
  library(
    {
      ...data,
      op: 'grant',
      id: row.id,
      expected: row.status,
      epoch: 1,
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

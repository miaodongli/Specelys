import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Account } from '../agent/codex/account.mjs'
import { Session } from '../agent/session.mjs'
import { apiReasoning } from '../agent/codex/runtime.mjs'

// App Server protocol fixtures only. Both the runtime and login check are injected.
class FakeRuntime extends EventEmitter {
  requests = []
  sent = []
  starts = 0
  stopped = false
  async start() {
    this.starts++
  }
  stop() {
    this.stopped = true
  }
  send(message) {
    this.sent.push(message)
  }
  async rpc(method, params) {
    this.requests.push({ method, params })
    if (this.handlers?.[method]) return this.handlers[method](params)
    switch (method) {
      case 'account/read':
        return { account: { type: 'chatgpt' } }
      case 'thread/start':
        return {
          thread: { id: 'th' },
          modelProvider: params.modelProvider,
          model: params.model ?? 'fixture-model',
          sandbox: { type: 'workspaceWrite', networkAccess: false },
          ...this.threadOverrides,
        }
      case 'turn/start':
        this.turnId = 'turn-' + this.requests.filter((r) => r.method === method).length
        this.early?.()
        return { turn: { id: this.turnId } }
      case 'turn/steer':
        return { turnId: this.turnId }
      case 'account/login/start':
        return { loginId: 'login-id', authUrl: 'https://auth.openai.com/test' }
      case 'account/logout':
      case 'account/login/cancel':
        return {}
      default:
        throw Error('Unexpected RPC ' + method)
    }
  }
  notify(method, params) {
    this.emit('event', { method, params: { threadId: 'th', turnId: this.turnId, ...params } })
  }
  call(id = 0, overrides = {}) {
    const params = {
      threadId: 'th',
      turnId: this.turnId,
      callId: 'c1',
      tool: 'plugin_discover',
      arguments: {},
      ...overrides,
    }
    this.emit('event', { id, method: 'item/tool/call', params })
  }
  complete(text = '完成') {
    this.notify('item/completed', { item: { type: 'agentMessage', text } })
    this.notify('turn/completed', { turn: { id: this.turnId, status: 'completed' } })
  }
}

const state = { plugins: [{ id: 'shapes', name: 'Shapes', current: '已打开，未保存 · 版本 2' }] }
const query = { provider: 'deepseek', key: 'fixture-only', text: '调整选中项', state }
const result = { ok: true, code: 'ok', state }
test('用量取当前占用含缓存，忽略旧轮次，等待压缩失败后清理并可重试', async () => {
  const { session, runtime, events } = fixture()
  await session.turn(query)
  const report = (turnId, totalTokens) =>
    runtime.notify('thread/tokenUsage/updated', {
      turnId,
      tokenUsage: {
        modelContextWindow: 100000,
        last: {
          inputTokens: totalTokens - 30,
          cachedInputTokens: 80000,
          outputTokens: 30,
          totalTokens,
        },
        total: { totalTokens: 2220000 },
      },
    })
  report(runtime.turnId, 95000)
  report('other', 20000)
  const last = () => events.findLast((e) => e.kind === 'context')
  assert.equal(last().phase, 'pending')
  assert.equal(last().used, 95000)
  runtime.notify('item/started', { item: { type: 'contextCompaction' } })
  runtime.notify('turn/completed', { turn: { id: runtime.turnId, status: 'failed' } })
  assert.equal(last().phase, 'failed')
  assert.ok(runtime.stopped)
  await session.turn(query)
  runtime.complete()
  assert.equal(last().phase, 'ready')
  assert.ok(last().estimated)
})
function fixture(logged = () => assert.fail('API 模式不应检查 ChatGPT 登录')) {
  const runtime = new FakeRuntime()
  const events = []
  const configs = []
  const session = new Session(
    (event) => events.push(event),
    (config) => {
      configs.push(config)
      return runtime
    },
    logged,
  )
  return { runtime, events, configs, session }
}

test('四种模型入口共用两个工具，只有匹配的读取操作能返回明细', async () => {
  for (const provider of ['codex', 'openai', 'deepseek', 'custom_' + 'a'.repeat(32)]) {
    const { runtime, events, session } = fixture(() => true)
    await session.turn({
      ...query,
      provider,
      model: 'fixture-model',
      key: provider === 'codex' ? undefined : query.key,
    })
    const start = runtime.requests.find((r) => r.method === 'thread/start').params
    assert.deepEqual(
      start.dynamicTools.map((t) => t.name),
      ['plugin_discover', 'plugin_call'],
    )
    assert.match(start.developerInstructions, /plugin_discover/)
    assert(!JSON.stringify(start).includes('shapes'))
    const args = { plugin: 'shapes', operation: 'items', params: { limit: 1 } }
    runtime.call(1, { callId: 'read', tool: 'plugin_call', arguments: args })
    const request = events.at(-1)
    runtime.call(2, {
      callId: 'change',
      tool: 'plugin_call',
      arguments: { plugin: 'shapes', operation: 'align' },
    })
    const data = { section: 'items', total: 1, rows: [{ id: 'A', count: 13 }] }
    for (const id of [events.at(-1).id, request.id]) {
      session.report({
        id,
        result: { ...result, operation: 'items', mode: 'read', raw: 'private', data },
      })
    }
    assert.deepEqual(
      runtime.sent.map((r) => r.id),
      [2, 1],
    )
    const [status, reading] = runtime.sent.map((r) => JSON.parse(r.result.contentItems[0].text))
    assert.equal(status.data, undefined)
    assert.deepEqual(reading.data, data)
    assert(!JSON.stringify(runtime.sent).includes('private'))
    runtime.complete()
  }
})

for (const [provider, modelProvider] of [
  ['codex', 'openai'],
  ['openai', 'openai_api'],
  ['deepseek', 'deepseek_api'],
]) {
  test(provider + ' 经同一会话接口处理两轮，工具回执交给原线程继续判断', async () => {
    const { runtime, events, configs, session } = fixture(
      provider === 'codex' ? () => true : undefined,
    )
    const request = { ...query, provider, key: provider === 'codex' ? undefined : query.key }
    await session.turn(request)
    if (provider === 'codex') {
      assert.deepEqual(runtime.requests.shift(), {
        method: 'account/read',
        params: { refreshToken: false },
      })
    }
    const start = runtime.requests[0].params
    assert.equal(start.modelProvider, modelProvider)
    assert.ok(start.dynamicTools.some((t) => t.name === 'plugin_call'))
    assert.ok(!start.isolatedDynamicTools)
    assert.ok(!runtime.requests[1].params.outputSchema)
    runtime.call(0, { tool: 'plugin_call', arguments: { plugin: 'shapes', operation: 'align' } })
    const first = events.at(-1)
    assert.equal(first.kind, 'call')
    session.report({
      id: first.id,
      result: { ...result, ok: false, code: 'stale', raw: 'private-marker' },
    })
    assert.equal(runtime.sent[0].id, 0)
    assert.equal(runtime.sent[0].result.success, false)
    assert.equal(JSON.parse(runtime.sent[0].result.contentItems[0].text).code, 'stale')
    assert.doesNotMatch(JSON.stringify(runtime.sent), /private-marker/)
    // A failed tool must not lock the model out of the next tool.
    runtime.call(1, { callId: 'c2' })
    assert.equal(events.at(-1).tool, 'plugin_discover')
    session.report({ id: events.at(-1).id, result })
    assert.equal(runtime.sent[1].result.success, true)
    runtime.complete('手动调整已保留')
    assert.deepEqual(events.at(-1), { kind: 'answer', text: '手动调整已保留' })
    await session.turn({ ...request, text: '解释一下刚才的操作' })
    runtime.complete()
    assert.equal(configs.length, 1)
    assert.equal(configs[0].provider, provider)
    assert.equal(runtime.starts, 1)
    assert.deepEqual(
      runtime.requests.map((r) => r.method),
      ['thread/start', 'turn/start', 'turn/start'],
    )
    assert.deepEqual(
      runtime.requests.slice(1).map((r) => r.params.threadId),
      ['th', 'th'],
    )
    assert.ok(!JSON.stringify(runtime.requests).includes(query.key))
  })
}

test('无登录或账户类型不符时不创建订阅线程', async () => {
  const absent = fixture(() => false)
  const request = { ...query, provider: 'codex', key: undefined }
  await assert.rejects(absent.session.turn(request), /登录/)
  assert.equal(absent.configs.length, 0)
  const wrong = fixture(() => true)
  wrong.runtime.handlers = { 'account/read': () => ({ account: { type: 'apiKey' } }) }
  await assert.rejects(wrong.session.turn(request), /登录/)
  assert.deepEqual(
    wrong.runtime.requests.map((r) => r.method),
    ['account/read'],
  )
})

test('模型、服务商或沙箱与要求不符时停止，不能把首条消息发给其他服务', async () => {
  for (const overrides of [
    { modelProvider: 'openai' },
    { model: 'wrong-model' },
    { sandbox: { type: 'workspaceWrite', networkAccess: true } },
    { sandbox: { type: 'dangerFullAccess', networkAccess: false } },
  ]) {
    const { runtime, session } = fixture()
    runtime.threadOverrides = overrides
    await assert.rejects(session.turn(query), /未能核实/)
    assert.deepEqual(
      runtime.requests.map((r) => r.method),
      ['thread/start'],
    )
  }
})

test('隔离动态工具需要空环境和明确的只读、无网络回执，失败不能发送用户内容', async () => {
  const valid = {
    cwd: 'empty',
    sandbox: { type: 'readOnly', networkAccess: false },
    isolatedDynamicTools: true,
  }
  for (const change of [
    { isolatedDynamicTools: undefined },
    { isolatedDynamicTools: false },
    { cwd: 'project' },
    { sandbox: { type: 'workspaceWrite', networkAccess: false } },
    { sandbox: { type: 'readOnly', networkAccess: true } },
    { sandbox: { type: 'readOnly' } },
    null,
  ]) {
    const { runtime, session } = fixture()
    runtime.child = { spsCwd: 'empty' }
    runtime.threadOverrides = { ...valid, ...change }
    if (change) {
      await assert.rejects(session.turn(query), /未能核实/)
      assert.deepEqual(runtime.requests.map((r) => r.method), ['thread/start'])
    } else {
      await session.turn(query)
      assert.deepEqual(runtime.requests.map((r) => r.method), ['thread/start', 'turn/start'])
      runtime.complete()
    }
    const start = runtime.requests[0].params
    assert.deepEqual(start.environments, [])
    assert.equal(start.isolatedDynamicTools, true)
    assert.equal(start.cwd, 'empty')
  }
})

test('会话不能复用已更换的账号、密钥或模型，指令不得携带当前密钥', async () => {
  const { session, runtime } = fixture()
  await assert.rejects(session.turn({ ...query, text: query.key }), /密钥/)
  assert.equal(runtime.starts, 0)
  await session.turn(query)
  assert.equal(await session.steer(query.key), false)
  runtime.complete()
  for (const change of [{ key: 'other-key' }, { provider: 'openai' }, { model: 'other-model' }]) {
    await assert.rejects(session.turn({ ...query, ...change }), /新建会话/)
  }
  assert.deepEqual(
    runtime.requests.map((r) => r.method),
    ['thread/start', 'turn/start'],
  )
})

test('错线程、错轮次、未知工具、重复调用和额外权限请求均不能执行', async () => {
  const { runtime, session, events } = fixture()
  runtime.early = () => runtime.call(0)
  await session.turn(query)
  for (const [i, options] of [
    { callId: 'c1' },
    { threadId: 'wrong', callId: 'c2' },
    { turnId: 'old', callId: 'c3' },
    { callId: 'c4', namespace: 'other' },
    { callId: 'c5', tool: 'shell' },
    { callId: 'c6', arguments: { path: 'source.csv' } },
    { callId: '' },
  ].entries())
    runtime.call(i + 1, options)
  runtime.emit('event', { id: 8, method: 'item/commandExecution/requestApproval', params: {} })
  assert.equal(events.filter((e) => e.kind === 'call').length, 1)
  assert.deepEqual(
    runtime.sent.map((r) => r.id),
    [1, 2, 3, 4, 5, 6, 7, 8],
  )
  assert.ok(runtime.sent.every((r) => r.error))
  const id = events.at(-1).id
  session.report({ id: 'wrong', result })
  session.report({ id, result })
  session.report({ id, result })
  assert.equal(runtime.sent.length, 9)
  assert.equal(runtime.sent.at(-1).id, 0)
  assert.equal(runtime.sent.at(-1).result.success, true)
})

test('两个会话的回执互不串用，跨轮迟到回执作废', async () => {
  const a = fixture(),
    b = fixture()
  await Promise.all([a.session.turn(query), b.session.turn(query)])
  a.runtime.call()
  b.runtime.call()
  const old = a.events.at(-1).id
  b.session.report({ id: old, result })
  assert.equal(b.runtime.sent.length, 0)
  b.session.report({ id: b.events.at(-1).id, result })
  assert.equal(b.runtime.sent.length, 1)
  a.runtime.complete()
  await a.session.turn(query)
  a.runtime.call()
  a.session.report({ id: old, result })
  assert.equal(a.runtime.sent.length, 0)
  a.session.report({ id: a.events.at(-1).id, result })
  assert.equal(a.runtime.sent.length, 1)
})

test('文本或流式消息中的 actions 只作答复显示，不能触发本机操作', async () => {
  const { session, runtime, events } = fixture()
  await session.turn(query)
  const text = JSON.stringify({
    actions: [{ tool: 'plugin_call', arguments: '{"plugin":"shapes","operation":"flip"}' }],
    reply: '完成',
  })
  runtime.notify('item/agentMessage/delta', { delta: text })
  runtime.complete(text)
  assert.deepEqual(events.filter((e) => e.kind !== 'context').slice(-2), [
    { kind: 'delta', text },
    { kind: 'answer', text },
  ])
  assert.equal(
    events.some((e) => e.kind === 'call'),
    false,
  )
  assert.equal(runtime.sent.length, 0)
})

test('追加必须获得当前轮确认，打断后清空悬挂回执', async () => {
  const { session, runtime, events } = fixture()
  assert.equal(await session.steer('已结束'), false)
  await session.turn(query)
  await assert.rejects(session.turn(query), /上一轮/)
  assert.equal(await session.steer('保留缩放'), true)
  assert.deepEqual(runtime.requests.at(-1), {
    method: 'turn/steer',
    params: {
      threadId: 'th',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: '保留缩放' }],
    },
  })
  runtime.handlers = { 'turn/steer': () => ({ turnId: 'another' }) }
  assert.equal(await session.steer('保持错位'), false)
  runtime.call()
  const id = events.at(-1).id
  session.close()
  session.report({ id, result })
  assert.deepEqual(
    runtime.sent.map((r) => r.method),
    ['turn/interrupt'],
  )
  assert.equal(runtime.stopped, true)
  runtime.complete()
  assert.ok(!events.some((e) => e.kind === 'answer'))
})

test('登录状态只走注入的检查，按 loginId 关联成功回调，登出关闭运行时', async () => {
  const runtimes = []
  let logged = false
  const account = new Account(
    () => {
      const r = new FakeRuntime()
      runtimes.push(r)
      return r
    },
    () => logged,
  )
  assert.deepEqual(await account.request('status'), { loggedIn: false, pending: false })
  assert.equal(runtimes.length, 0)
  const started = await account.request('login')
  assert.equal(started.authUrl, 'https://auth.openai.com/test')
  const r = runtimes[0]
  assert.deepEqual(r.requests, [{ method: 'account/login/start', params: { type: 'chatgpt' } }])
  r.notify('account/login/completed', { loginId: 'wrong', success: true })
  assert.equal((await account.request('status')).pending, true)
  logged = true
  r.notify('account/login/completed', { loginId: 'login-id', success: true })
  assert.ok(r.stopped)
  assert.deepEqual(await account.request('status'), { loggedIn: true, pending: false })
  assert.deepEqual(await account.request('logout'), { loggedIn: false })
  assert.deepEqual(runtimes[1].requests, [{ method: 'account/logout', params: null }])
  assert.ok(runtimes[1].stopped)
})

test('设备码登录可取消，迟到回调无效，失败与运行时退出均能反馈', async () => {
  const runtime = new FakeRuntime()
  runtime.handlers = {
    'account/login/start': ({ type }) => {
      if (type === 'chatgpt') throw Error('callback unavailable')
      assert.equal(type, 'chatgptDeviceCode')
      return {
        loginId: 'device',
        verificationUrl: 'https://chatgpt.com/device',
        userCode: 'sample',
      }
    },
  }
  const account = new Account(
    () => runtime,
    () => false,
  )
  const start = await account.request('login')
  assert.equal(start.userCode, 'sample')
  assert.equal(start.authUrl, 'https://chatgpt.com/device')
  await account.request('cancel')
  assert.deepEqual(runtime.requests.at(-1), {
    method: 'account/login/cancel',
    params: { loginId: 'device' },
  })
  runtime.notify('account/login/completed', { loginId: 'device', success: true })
  assert.deepEqual(await account.request('status'), { loggedIn: false, pending: false })
  assert.ok(runtime.stopped)

  for (const reason of ['rejected', 'closed']) {
    const r = new FakeRuntime()
    const next = new Account(
      () => r,
      () => false,
    )
    await next.request('login')
    if (reason === 'closed') r.emit('closed')
    else r.notify('account/login/completed', { loginId: 'login-id', success: false })
    await assert.rejects(next.request('status'), /重新登录/)
  }
})

test('登录回调地址不在官方来源时拒绝跳转', async () => {
  const runtime = new FakeRuntime()
  runtime.handlers = {
    'account/login/start': () => ({
      loginId: 'bad',
      authUrl: 'https://auth.openai.com.other.invalid/login',
    }),
  }
  const account = new Account(
    () => runtime,
    () => false,
  )
  await assert.rejects(account.request('login'), /无法发起/)
  assert.ok(runtime.stopped)
})

test('API 档位严格按服务和完整模型 ID 匹配，账号能力独立', () => {
  for (const id of ['deepseek-flash', 'deepseek-v4-pro']) {
    assert.deepEqual(apiReasoning('deepseek', id), {
      efforts: ['none', 'low', 'high', 'max'],
      defaultEffort: 'high',
    })
    assert.deepEqual(apiReasoning('openai', id), { efforts: [] })
  }
  assert.deepEqual(apiReasoning('openai', 'gpt-5.4-mini'), {
    efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'none',
  })
  assert.deepEqual(apiReasoning('codex', 'gpt-5.4-mini'), { efforts: [] })
  assert.deepEqual(apiReasoning('openai', 'gpt-5.4-mini-custom'), { efforts: [] })
  assert.deepEqual(apiReasoning('deepseek', 'gpt-5.4-mini'), { efforts: [] })
  assert.equal(apiReasoning('openai', 'gpt-6.3-astra').defaultEffort, 'medium')
  assert.ok(!apiReasoning('openai', 'gpt-6.3-astra').efforts.includes('none'))
})

test('三路均可原线程逐轮调强度并恢复默认，追加和工具结果沿用当前档位', async () => {
  for (const [provider, selected, expected, context] of [
    ['deepseek', 'max', 'high', {}],
    ['openai', 'xhigh', 'none', {}],
    ['codex', 'max', 'low', { efforts: ['low', 'max'], defaultEffort: 'low' }],
  ]) {
    const { session, runtime, events } = fixture(() => true)
    const request = { ...query, provider }
    await session.turn(request, context)
    runtime.complete()
    await session.turn({ ...request, effort: selected }, context)
    await session.steer('补充要求')
    runtime.call()
    session.report({ id: events.at(-1).id, result })
    runtime.complete()
    await session.turn(request, context)
    runtime.complete()
    const starts = runtime.requests.filter((r) => r.method === 'turn/start')
    assert.equal(runtime.requests.filter((r) => r.method === 'thread/start').length, 1)
    assert.equal(runtime.starts, 1)
    assert.ok(starts.every((r) => r.params.threadId === 'th'))
    assert.ok(!Object.hasOwn(starts[0].params, 'effort'))
    assert.deepEqual(
      starts.map((r) => r.params.effort),
      [undefined, selected, expected],
    )
    assert.ok(
      !Object.hasOwn(runtime.requests.find((r) => r.method === 'turn/steer').params, 'effort'),
    )
    assert.equal(runtime.sent.length, 1)
  }
})

test('不信任浏览器伪造的档位或能力，未知模型可用默认模式', async () => {
  for (const request of [
    { ...query, effort: 'medium', efforts: ['medium'] },
    { ...query, provider: 'openai', effort: 'max' },
    { ...query, provider: 'codex', effort: 'low', efforts: ['low'] },
    { ...query, model: 'unknown', effort: 'high' },
    { ...query, effort: ['none'] },
    { ...query, effort: false },
  ]) {
    const { session, runtime } = fixture(() => true)
    await assert.rejects(session.turn(request), /推理强度/)
    assert.equal(runtime.starts, 0)
  }
  const { session, runtime } = fixture()
  await session.turn({ ...query, model: 'unknown' })
  assert.ok(!Object.hasOwn(runtime.requests.at(-1).params, 'effort'))
  runtime.complete()
  for (const effort of ['ultra', 'persistent', 'unknown', 'disabled']) {
    await assert.rejects(
      session.turn({ ...query, model: 'unknown', effort }, { efforts: [effort] }),
      /推理强度/,
    )
  }
  assert.equal(runtime.requests.length, 2)
})

test('服务仅声明档位时可以清除上轮覆盖，可信目录比内置值优先', async () => {
  const { session, runtime } = fixture()
  const context = { efforts: ['low'] }
  await assert.rejects(session.turn({ ...query, effort: 'max' }, context), /推理强度/)
  await session.turn({ ...query, effort: 'low' }, context)
  runtime.complete()
  await session.turn(query, context)
  assert.equal(runtime.requests.at(-1).params.collaborationMode.settings.reasoning_effort, null)
  assert.equal(runtime.requests.at(-1).params.threadId, 'th')
  runtime.complete()
  await session.turn(query, { ...context, defaultEffort: 'low' })
  assert.equal(runtime.requests.at(-1).params.effort, 'low')
})

function workContext(work) {
  const st = lstatSync(work, { bigint: true })
  return { work, workIdentity: st.ino + ':' + st.birthtimeNs }
}

function workFixture(t) {
  const parent = realpathSync(tmpdir())
  const root = mkdtempSync(join(parent, 'sps-output-'))
  const work = join(root, 'work')
  mkdirSync(work)
  const fx = fixture()
  t.after(() => {
    fx.session.close()
    assert.equal(dirname(realpathSync(root)), parent)
    assert.equal(realpathSync(root), root)
    rmSync(root, { recursive: true })
  })
  let id = 0
  function generate(files) {
    fx.runtime.call(++id, {
      callId: 'generate-' + id,
      tool: 'plugin_call',
      arguments: { files, plugin: 'shapes', operation: 'load' },
    })
    return fx.session.transfers
  }
  return { ...fx, root, work, generate }
}

test('工作区按目录描述符固定，支持任意子目录、同名文件和逐块传输，回执无原文', async (t) => {
  const { session, runtime, root, work, generate, events } = workFixture(t)
  const nested = join(work, '新目录', 'nested')
  mkdirSync(nested, { recursive: true })
  const small = Buffer.from('SYNTHETIC_CONTENT_ONLY')
  const big = Buffer.alloc(96 * 1024 * 2 + 37, 31)
  writeFileSync(join(work, 'curve.csv'), small)
  writeFileSync(join(nested, 'curve.csv'), big)
  await session.turn(
    { ...query, text: 'curve.csv 和 新目录/nested/curve.csv 是红外谱', work: root },
    workContext(work),
  )
  renameSync(work, join(root, 'moved'))
  mkdirSync(work)
  writeFileSync(join(work, 'curve.csv'), 'untrusted replacement')
  const files = ['/work/curve.csv', './新目录/nested/curve.csv']
  await generate(files)
  const call = events.at(-1)
  assert.equal(call.kind, 'call')
  assert.deepEqual(call.args, {
    files: ['curve.csv', 'curve.csv'],
    origin: 'project',
    plugin: 'shapes',
    operation: 'load',
  })
  assert.deepEqual(call.projectPaths, ['curve.csv', '新目录/nested/curve.csv'])
  const chunks = events.filter((event) => event.kind === 'artifact')
  assert.deepEqual(
    chunks.map((c) => c.index),
    [0, 1, 1, 1],
  )
  assert.ok(chunks.every((c) => c.id === call.id && c.data.length <= 128 * 1024))
  const bytes = (i) =>
    Buffer.concat(chunks.filter((c) => c.index === i).map((c) => Buffer.from(c.data, 'base64')))
  assert.ok(bytes(0).equals(small))
  assert.ok(bytes(1).equals(big))
  session.report({
    id: call.id,
    result: { ...result, state: { ...state, input: 'selection', files }, raw: small },
  })
  session.report({ id: call.id, result })
  assert.equal(runtime.sent.length, 1)
  assert.equal(runtime.sent[0].result.success, true)
  assert.equal(JSON.parse(runtime.sent[0].result.contentItems[0].text).state, undefined)
  assert.doesNotMatch(
    JSON.stringify(runtime.sent),
    /SYNTHETIC_CONTENT_ONLY|curve\.csv|新目录|nested|untrusted/,
  )
})

test('拒绝穿越、软硬链接、管道、目录和超限，整批失败后同线程可纠正', async (t) => {
  const { session, runtime, root, work, generate, events } = workFixture(t)
  const outside = join(root, 'private.csv')
  writeFileSync(outside, 'PRIVATE_FIXTURE')
  writeFileSync(join(work, 'ok.csv'), 'synthetic')
  symlinkSync(outside, join(work, 'link.csv'))
  symlinkSync(root, join(work, 'linked'))
  linkSync(outside, join(work, 'hard.csv'))
  mkdirSync(join(work, 'sub'))
  mkdirSync(join(work, 'folder.csv'))
  mkdirSync(join(work, '.ssh'))
  writeFileSync(join(work, '.ssh', 'private.csv'), 'PRIVATE_FIXTURE')
  execFileSync('/usr/bin/mkfifo', [join(work, 'pipe.csv')])
  for (const [file, size] of [
    ['empty.csv', 0],
    ['big.csv', 100_000_001],
    ['large.csv', 20_000_000],
  ]) {
    const name = join(work, file)
    writeFileSync(name, '')
    truncateSync(name, size)
  }
  writeFileSync(join(work, 'input.custom'), 'ok')
  await session.turn({ ...query, text: 'ok.csv 与 input.custom 是红外谱' }, workContext(work))
  const invalid = [
    '.ssh/private.csv',
    '/work/./.ssh/private.csv',
    '../private.csv',
    '/work/../private.csv',
    'sub/../../private.csv',
    outside,
    '/work2/private.csv',
    'C:\\private.csv',
    'linked/private.csv',
    'link.csv',
    'hard.csv',
    'pipe.csv',
    'folder.csv',
    'missing.csv',
    'ok.csv/.',
    'empty.csv',
    'big.csv',
    'unknown.xyz',
  ]
  for (const path of invalid) {
    await generate(['ok.csv', path])
    const response = runtime.sent.at(-1).result
    assert.equal(response.success, false)
    const body = JSON.parse(response.contentItems[0].text)
    assert.equal(body.index, 1)
    assert.ok(body.code && body.hint)
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE_FIXTURE|\.csv|sps-output-/)
  }
  await generate(Array(6).fill('large.csv'))
  assert.equal(JSON.parse(runtime.sent.at(-1).result.contentItems[0].text).code, 'file_size')
  assert.equal(
    events.some((e) => ['call', 'artifact'].includes(e.kind)),
    false,
  )
  await generate(['input.custom'])
  assert.deepEqual(events.at(-1).args.files, ['input.custom'])
  assert.equal(events.at(-1).kind, 'call')
  assert.equal(runtime.starts, 1)
  assert.equal(runtime.requests.filter((r) => r.method === 'turn/start').length, 1)
})

test('会话停止时不再发下一块，已排队的调用和早到回执失效', async (t) => {
  const { session, runtime, work, generate, events } = workFixture(t)
  writeFileSync(join(work, 'a.csv'), Buffer.alloc(200_000))
  await session.turn({ ...query, text: 'a.csv 是红外谱' }, workContext(work))
  let unblock, notify
  const first = new Promise((resolve) => {
    notify = resolve
  })
  const hold = new Promise((resolve) => {
    unblock = resolve
  })
  session.emit = (event) => {
    events.push(event)
    if (event.kind === 'artifact') {
      notify(event.id)
      return hold
    }
  }
  const pending = generate(['a.csv'])
  const queued = generate(['a.csv'])
  session.report({ id: await first, result })
  assert.equal(runtime.sent.length, 0)
  session.close()
  unblock()
  await Promise.all([pending, queued])
  assert.equal(events.filter((e) => e.kind === 'artifact').length, 1)
  assert.ok(!events.some((e) => e.kind === 'call'))
  assert.deepEqual(
    runtime.sent.map((m) => m.method),
    ['turn/interrupt'],
  )
})

test('项目根身份缺失、替换或与描述符不一致时不创建运行时', async (t) => {
  const { session, work, runtime } = workFixture(t)
  await assert.rejects(session.turn(query, { work }), /替换/)
  await assert.rejects(session.turn(query, { work, workIdentity: 'stale' }), /替换/)
  assert.equal(runtime.starts, 0)
})

test('同一 Core 线程能实时发现、停用并重新查询，普通回执过滤详细数据', async () => {
  const { session, runtime, events } = fixture()
  await session.turn({ ...query, state: { plugins: [], payload: 'never-send' } })
  assert(!JSON.stringify(runtime.requests).includes('never-send'))
  runtime.call(0)
  session.report({ id: events.at(-1).id, result: { ...result, data: state.plugins } })
  const replies = () => runtime.sent.map((m) => JSON.parse(m.result.contentItems[0].text))
  assert.deepEqual(replies()[0].data, state.plugins)
  runtime.call(1, {
    callId: 'single',
    tool: 'plugin_call',
    arguments: { plugin: 'shapes', operation: 'align' },
  })
  session.report({
    id: events.at(-1).id,
    result: {
      ...result,
      summary: '已对齐',
      data: { coordinates: [1, 2] },
      resultId: 'A',
      version: 4,
    },
  })
  assert.deepEqual(replies()[1], {
    ok: true,
    code: 'ok',
    resultId: 'A',
    version: 4,
  })
  runtime.call(2, {
    callId: 'missing',
    tool: 'plugin_call',
    arguments: { plugin: 'shapes', operation: 'align' },
  })
  session.report({
    id: events.at(-1).id,
    result: { ok: false, code: 'plugin_missing', data: { coordinates: [1, 2] } },
  })
  assert.deepEqual(replies()[2], { ok: false, code: 'plugin_missing' })
  runtime.call(3, { callId: 'again' })
  session.report({ id: events.at(-1).id, result: { ...result, data: [] } })
  assert.deepEqual(replies()[3].data, [])
  assert.equal(runtime.starts, 1)
  runtime.complete()
})

test('未知命令、路径标识和越权请求不交给插件，允许同一轮纠正', async () => {
  const { session, runtime, events } = fixture()
  await session.turn(query)
  for (const [i, args] of [
    { plugin: '../a', operation: 'save' },
    { plugin: 'a', operation: 'run', extra: true },
    { plugin: 'a', operation: 'run', params: [] },
    { plugin: 'a', operation: 'edit..value' },
    { operation: 'call' },
    { plugin: 'a', operation: 'call', params: { k: 'q'.repeat(66000) } },
  ].entries()) {
    runtime.call(i, { callId: 'invalid-' + i, tool: 'plugin_call', arguments: args })
  }
  assert.equal(events.filter((e) => e.kind === 'call').length, 0)
  assert.equal(runtime.sent.length, 6)
  assert(runtime.sent.every((r) => r.error))
  runtime.call(7, {
    callId: 'retry',
    tool: 'plugin_call',
    arguments: { plugin: 'a', operation: 'entry.read' },
  })
  assert.equal(events.at(-1).tool, 'plugin_call')
  session.report({
    id: events.at(-1).id,
    result: { ...result, operation: 'entry.read', mode: 'read', data: ['z'.repeat(66000)] },
  })
  assert.equal(JSON.parse(runtime.sent.at(-1).result.contentItems[0].text).code, 'page_too_large')
  runtime.complete()
})

test('原件分类只能返回受控元数据，未知类型先问，确认后仍不交给 shell，也拒绝插件逐点读取', async (t) => {
  const { session, work, runtime, events, generate, configs } = workFixture(t)
  const input = join(work, 'unknown.csv')
  writeFileSync(input, 'X,Y\n4000,0.12345\n400,0.54321\nPRIVATE_MARK')
  writeFileSync(join(work, 'film.csv'), 'Binding energy (eV),PRIVATE_MARK\n123,211')
  const ctx = workContext(work)
  await session.turn({ ...query, text: '列出这个项目有哪些待处理文件' }, ctx)
  const workdir = realpathSync('/proc/self/fd/' + configs[0].workFd)
  assert.notEqual(workdir, work)
  runtime.call(82, { callId: 'discover', arguments: { inputs: true } })
  const info = JSON.parse(runtime.sent.at(-1).result.contentItems[0].text)
  assert.equal(info.files[0].type, 'XPS')
  assert.equal(info.files[1].ask, true)
  await generate(['unknown.csv'])
  assert.equal(JSON.parse(runtime.sent.at(-1).result.contentItems[0].text).code, 'type_required')
  assert.ok(!events.some((e) => e.kind === 'artifact'))
  runtime.complete('这份数据属于哪种类型？')
  await session.turn({ ...query, text: 'unknown.csv 是红外谱，请使用本机插件处理' }, ctx)
  await generate(['unknown.csv'])
  assert.equal(events.at(-1).kind, 'call')
  session.report({ id: events.at(-1).id, result: { ...result, summary: 'PRIVATE_MARK' } })
  runtime.call(83, {
    callId: 'read-raw',
    tool: 'plugin_call',
    arguments: { plugin: 'shapes', operation: 'read', params: { section: 'points' } },
  })
  assert.equal(JSON.parse(runtime.sent.at(-1).result.contentItems[0].text).code, 'local_only')
  assert.throws(() => lstatSync(join(workdir, 'unknown.csv')), /ENOENT/)
  assert.doesNotMatch(
    JSON.stringify([runtime.requests, runtime.sent]),
    /PRIVATE_MARK|0\.12345|0\.54321|Binding energy/,
  )
})

test('明确点名的未知源文件直接本地追问，用户补充类型后继续，原件仍不可见', async (t) => {
  const { session, work, runtime, events, generate, configs } = workFixture(t)
  writeFileSync(join(work, 'unknown.csv'), 'X,Y\n4000,0.12345\n400,0.54321\nLOCAL_ONLY')
  const ctx = workContext(work)
  const initial = '请分析 unknown.csv，做一次寻峰'
  await session.turn({ ...query, text: initial }, ctx)
  assert.equal(runtime.starts, 0)
  assert.equal(runtime.requests.length, 0)
  assert.equal(events.at(-1).kind, 'answer')
  assert.match(events.at(-1).text, /unknown\.csv.*什么数据/)
  await session.turn({ ...query, text: '这是红外吸光度谱，先不要保存。' }, ctx)
  assert.equal(runtime.starts, 1)
  const turn = runtime.requests.find((x) => x.method === 'turn/start')
  const sent = JSON.parse(turn.params.input[0].text)
  assert.equal(sent.previousRequest, initial)
  assert.equal(sent.localInputs[0].confirmed, true)
  assert.throws(
    () => lstatSync(join(realpathSync('/proc/self/fd/' + configs[0].workFd), 'unknown.csv')),
    /ENOENT/,
  )
  await generate(['unknown.csv'])
  assert.equal(events.at(-1).kind, 'call')
  assert.doesNotMatch(
    JSON.stringify([runtime.requests, runtime.sent]),
    /LOCAL_ONLY|0\.12345|0\.54321/,
  )
})

test('只显示公开摘要和进度，不呈现推理正文，也不把进度当成最终回答', async () => {
  const { session, runtime, events } = fixture()
  await session.turn({ ...query, provider: 'openai' })
  runtime.notify('item/reasoning/textDelta', { delta: 'UNPUBLISHED' })
  runtime.notify('item/reasoning/summaryTextDelta', { delta: '公开概述' })
  runtime.notify('item/completed', {
    item: { type: 'reasoning', summary: ['公开概述'], content: ['UNPUBLISHED'] },
  })
  runtime.notify('item/completed', {
    item: { type: 'agentMessage', phase: 'commentary', text: '正在核对本机状态' },
  })
  runtime.complete('完成回复')
  assert.deepEqual(
    events.filter((e) => ['summaryDelta', 'summary', 'commentary', 'answer'].includes(e.kind)),
    [
      { kind: 'summaryDelta', text: '公开概述' },
      { kind: 'summary', text: '公开概述' },
      { kind: 'commentary', text: '正在核对本机状态' },
      { kind: 'answer', text: '完成回复' },
    ],
  )
  assert.doesNotMatch(JSON.stringify(events), /UNPUBLISHED|gpt-|正在连接|正在请求/)
})

test('用户明确指定当前启用插件可以接续本机追问，模型工具参数不能代替用户确认', async (t) => {
  const { session, work, generate, events, runtime } = workFixture(t)
  const ctx = workContext(work)
  writeFileSync(join(work, 'unit.csv'), 'x,y\n1,2')
  await session.turn({ ...query, text: '请分析 unit.csv' }, ctx)
  assert.equal(runtime.starts, 0)
  await session.turn({ ...query, text: '请使用 Shapes 插件处理。' }, ctx)
  assert.equal(runtime.starts, 1)
  await generate(['unit.csv'])
  assert.equal(events.at(-1).kind, 'call')
  assert.equal(events.at(-1).args.plugin, 'shapes')
})

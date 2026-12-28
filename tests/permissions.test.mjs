import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  linkSync,
  renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { library, prepareContext, activeContext, permissionStore } from '../agent/library.mjs'
import { Authority, decision, scopeKey } from '../agent/permissions/policy.mjs'
import { takeReferences, selectResource } from '../agent/permissions/resources.mjs'
import { review } from '../agent/permissions/review.mjs'

function lab(t) {
  const old = process.env.HOME
  const home = mkdtempSync(join(tmpdir(), 'sps-authority-'))
  process.env.HOME = home
  t.after(() => {
    process.env.HOME = old
    rmSync(home, { recursive: true, force: true })
  })
  function project(label) {
    const path = join(home, label)
    mkdirSync(path)
    const { id: projectId } = library({ action: 'addProject', path })
    return (provider = 'openai', model = 'gpt-5.4-mini', identity = 'connection-a') => {
      const chat = {
        id: randomUUID(),
        provider,
        model,
        projectId,
        updated: 1,
        messages: [{ role: 'you', text: '调整两张测试图' }],
      }
      library({ action: 'saveChat', chat })
      return prepareContext({ ...chat, conversationId: chat.id }, identity)
    }
  }
  const first = project('A'),
    second = project('B'),
    ctx = first()
  const settings = (op = 'view', extra = {}) =>
    library({ action: 'permissions', projectId: ctx.projectId, op, ...extra })
  return { home, first, second, ctx, settings }
}
const change = {
  kind: 'edit',
  plugin: 'drawing',
  generation: 'a'.repeat(32),
  document: 'v',
  label: '修改当前工程',
  resource: 'shape',
}
function gate(ctx, ask, judge) {
  return new Authority({
    ctx,
    store: permissionStore,
    ask,
    judge,
    signal: new AbortController().signal,
    prompts: ['修改当前选区'],
  })
}
test('三档分开决策，权限底线不可由档位、审核或声明覆盖', () => {
  for (const mode of ['restricted', 'auto', 'autonomous']) {
    assert.equal(decision(mode, { kind: 'unknown' }), 'deny')
    assert.equal(decision(mode, { kind: 'source' }), 'ask')
    assert.equal(decision(mode, { kind: 'install', trusted: false }), 'ask')
    assert.equal(decision(mode, { kind: 'read' }), 'allow')
  }
  assert.equal(decision('restricted', change), 'ask')
  assert.equal(decision('auto', change), 'review')
  assert.equal(decision('autonomous', change), 'allow')
})
test('同一批次仅审核一次，换工程、版本或任务需要重新判断', async (t) => {
  const { ctx } = lab(t)
  let count = 0
  const judge = async () => {
    count++
    return 'allow'
  }
  const auth = gate(ctx, assert.fail, judge)
  await Promise.all([auth.require(change), auth.require(change)])
  await auth.require(change)
  assert.equal(count, 1)
  await auth.require({ ...change, document: 'other' })
  await auth.require({ ...change, generation: 'b'.repeat(32) })
  await gate(ctx, assert.fail, judge).require(change)
  assert.equal(count, 4)
})
test('人工审批、显式拒绝、单次权限和撤销不通过旧会话恢复', async (t) => {
  const { first, second, settings, ctx } = lab(t)
  settings('mode', { mode: 'restricted' })
  const fresh = first()
  let asked = 0
  const refused = gate(
    fresh,
    async () => {
      asked++
      return 'deny'
    },
    assert.fail,
  )
  await assert.rejects(refused.require(change), { code: 'permission_denied' })
  await assert.rejects(refused.require(change), { code: 'permission_denied' })
  assert.equal(asked, 1)
  const once = gate(
    fresh,
    async () => {
      asked++
      return 'once'
    },
    assert.fail,
  )
  await once.require(change)
  await once.require(change)
  assert.equal(asked, 3)
  const allowance = gate(fresh, async () => 'project', assert.fail)
  await allowance.require(change)
  await gate(first(), assert.fail, assert.fail).require(change)
  await assert.rejects(
    gate(first('openai', 'gpt-5.4-mini', 'other'), async () => 'deny', assert.fail).require(change),
  )
  await assert.rejects(
    gate(
      second(),
      async () => 'deny',
      async () => 'deny',
    ).require(change),
  )
  const [grant] = settings().grants
  assert.ok(grant.id)
  assert.ok(settings('revoke', { id: grant.id }).retire.includes(fresh.conversationId))
  assert.equal(activeContext(fresh), false)
  await assert.rejects(allowance.require(change), { code: 'permission_expired' })
  assert.equal(settings().grants.length, 0)
  assert.ok(ctx.work)
})
test('跨目录引用只来自本轮用户，禁止试探、链接和替换', (t) => {
  const { home } = lab(t)
  const folder = join(home, '插件源')
  mkdirSync(folder)
  const path = join(folder, 'kit.tar.gz')
  writeFileSync(path, 'local')
  const { text, refs } = takeReferences('请检查 ' + folder + '/ 里的插件，别碰别的文件')
  assert.equal(refs.size, 1)
  assert(!text.includes(folder))
  const resource = selectResource([...refs.values()][0])
  assert.equal(resource.type, 'directory')
  symlinkSync(path, join(folder, 'linked.tar.gz'))
  assert.throws(() => selectResource(join(folder, 'linked.tar.gz')))
  linkSync(path, join(folder, 'other.tar.gz'))
  assert.throws(() => selectResource(path))
  assert.throws(() => selectResource(join(folder, '.env')))
  assert.throws(() => selectResource(folder + '/../A'))
  renameSync(folder, folder + '-old')
  mkdirSync(folder)
  assert.throws(() => resource.verify())
})
test('同版本不同内容摘要不能复用安装批准', () => {
  assert.notEqual(scopeKey({ ...change, digest: 'a' }), scopeKey({ ...change, digest: 'b' }))
})
test('独立审核严格解析，拒绝错误、越权或含额外文字的建议', async () => {
  const config = { provider: 'openai', key: 'sps-local-fixture', model: 'gpt-5.4-mini' }
  const run = async (answer) =>
    review(
      config,
      { request: '调整当前工程', kind: 'edit' },
      new AbortController().signal,
      async (_url, { body }) => {
        const payload = JSON.parse(body)
        assert(!payload.tools?.length)
        assert.equal(payload.store, false)
        assert(!body.includes('fixture'))
        return Response.json({
          output: [{ type: 'message', content: [{ type: 'output_text', text: answer }] }],
        })
      },
    )
  assert.equal(await run('allow'), 'allow')
  assert.equal(await run('deny'), 'deny')
  assert.equal(await run('allow all'), 'ask')
  assert.equal(await run('{"allow":true}'), 'ask')
})

test('本机批准按请求、会话、项目和账号绑定，决策过期不能被另一个窗口重放', async (t) => {
  const { ctx, settings, first } = lab(t)
  const { Dispatch } = await import('../agent/permissions/dispatch.mjs')
  let event
  const begin = () =>
    new Dispatch({
      context: ctx,
      config: { provider: 'codex' },
      active: { transfers: new AbortController(), prompts: ['查看指定的目录'] },
      emit: (v) => {
        event = v
      },
    })
  const a = begin(),
    b = begin()
  const pending = a.question('permission', { label: 'first' })
  const firstEvent = event
  assert.equal(b.answer(firstEvent.id, { proof: firstEvent.proof, choice: 'always' }), false)
  assert.equal(a.answer(randomUUID(), { proof: firstEvent.proof, choice: 'once' }), false)
  assert.equal(a.answer(firstEvent.id, { proof: randomUUID(), choice: 'always' }), true)
  await assert.rejects(pending, { code: 'approval_timeout' })
  assert.equal(a.answer(firstEvent.id, { proof: firstEvent.proof, choice: 'once' }), false)
  const again = a.question('permission', { label: 'second' })
  a.active.transfers.abort()
  await assert.rejects(again, { code: 'cancelled' })
  assert.equal(a.answer(event.id, { proof: event.proof, choice: 'once' }), false)
  assert.equal(settings().grants.length, 0)
  const hold = Promise.withResolvers()
  const reviewStarted = Promise.withResolvers()
  const auth = gate(first(), assert.fail, async () => {
    reviewStarted.resolve()
    return hold.promise
  })
  const attempt = auth.require(change)
  await reviewStarted.promise
  auth.steer()
  hold.resolve('allow')
  await assert.rejects(attempt, { code: 'stale' })
})

test('受保护的外部文件无法进入普通文本出口，明确选用的普通文件不扩大到相邻文件', async (t) => {
  const { home, ctx, settings, first } = lab(t)
  const { resourceAccess } = await import('../agent/permissions/resources.mjs')
  const src = join(home, 'fixtures')
  mkdirSync(src)
  const marker = 'LOCAL_VALUE_' + randomUUID()
  writeFileSync(join(src, 'guide.md'), '合成测试文档')
  writeFileSync(join(src, 'spectrum.vms'), marker)
  writeFileSync(join(src, 'renamed.md'), '1.01,2.0123\n3.14,4.1234\n' + marker)
  writeFileSync(
    join(src, 'encoded.py'),
    'print("' + Buffer.from(marker.repeat(15)).toString('base64') + '")',
  )
  writeFileSync(join(src, 'secrets.key'), marker)
  const access = (path, ask = async () => 'always', context = ctx) => {
    const auth = gate(context, ask, assert.fail)
    const env = { refs: new Map([['r', path]]), inputs: new Map(), auth, context }
    return (mode, file) => resourceAccess(env, { source: 'r', mode, file })
  }
  const single = access(join(src, 'guide.md'))
  assert.equal((await single('read')).text, '合成测试文档')
  await assert.rejects(single('read', 'spectrum.vms'))
  await assert.rejects(single('list'))
  const folder = access(src)
  const listing = await folder('list')
  assert(listing.entries.some((r) => r.name === 'guide.md'))
  assert(listing.entries.every((r) => r.name !== 'secrets.key'))
  for (const file of ['spectrum.vms', 'renamed.md', 'encoded.py']) {
    const result = await folder('read', file)
    assert(!result.ok)
    assert(!JSON.stringify(result).includes(marker))
  }
  await assert.rejects(folder('read', '../A/target'))
  const alias = await folder('input', 'spectrum.vms')
  assert.match(alias.file, /^input_[0-9a-f]{20}$/)
  assert(!JSON.stringify(alias).includes(marker))
  const later = first()
  assert.equal((await access(src, assert.fail, later)('read', 'guide.md')).text, '合成测试文档')
  const rows = settings().grants
  const grant = rows.find((g) => g.target === src && g.label.includes('普通'))
  assert.ok(grant.id)
  settings('shorten', { id: grant.id, duration: 'project' })
  assert(!activeContext(later))
  const next = first()
  const expiring = gate(next, assert.fail, assert.fail)
  const target = selectResource(src)
  await expiring.require({
    kind: 'external',
    scope: 'read',
    resource: target.binding,
    label: '普通',
  })
  assert(expiring.expiry > Date.now())
  t.mock.method(Date, 'now', () => expiring.expiry + 10)
  await assert.rejects(expiring.require(change), { code: 'permission_expired' })
})
test('独立审批无返回、异常、无审核能力、被取消和不可信声明都不能放行', async (t) => {
  const { ctx } = lab(t)
  for (const judge of [
    async () => undefined,
    async () => {
      throw Error()
    },
    async () => ({ allow: true }),
    async () => 'maybe',
  ]) {
    let asked = 0
    await assert.rejects(
      gate(
        ctx,
        async () => {
          asked++
          return 'deny'
        },
        judge,
      ).require(change),
      { code: 'permission_denied' },
    )
    assert.equal(asked, 1)
  }
  assert.equal(
    await review({ provider: 'codex' }, change, new AbortController().signal, assert.fail),
    'ask',
  )
  const auth = gate(ctx, async () => 'deny', assert.fail)
  await assert.rejects(auth.require({ ...change, kind: 'install', trusted: false }), {
    code: 'permission_denied',
  })
  const stopped = new AbortController()
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  const task = new Authority({
    store: permissionStore,
    ctx,
    signal: stopped.signal,
    prompts: ['修改当前选择'],
    ask: assert.fail,
    judge: async () => {
      started.resolve()
      return waiting.promise
    },
  })
  const inflight = task.require(change)
  await started.promise
  stopped.abort()
  waiting.resolve('allow')
  await assert.rejects(inflight, { code: 'cancelled' })
})
test('包清单与回执都不能额外带入可恢复内容', async () => {
  const { receipt, context } = await import('../agent/contract.mjs')
  const marker = 'LOCAL_META_' + randomUUID()
  const body = {
    id: 'curve2',
    mode: 'read',
    title: '状态',
    description: '1,2\n3,4\n' + marker,
    returns: '状态',
    input: {
      raw: marker,
      points: [1, 2, 3, 4, 5, 6],
      image: 'data:image/png;base64,' + marker,
      relative: 'current',
      names: ['one', 'two'],
    },
  }
  const result = receipt(
    { ok: true, code: 'ok', data: body },
    { tool: 'plugin_discover', args: { plugin: 'test', operation: 'curve2' } },
  )
  assert(!JSON.stringify(result).includes(marker))
  assert.deepEqual(result.data.input.names, ['one', 'two'])
  assert(!('points' in result.data.input))
  assert(
    !JSON.stringify(
      context({ plugins: [{ id: 'example', name: 'ok', description: body.description }] }),
    ).includes(marker),
  )
})

test('直接选择嵌套目录不能绕过依赖、虚拟环境和凭据保护', (t) => {
  const { home } = lab(t)
  for (const segment of ['node_modules', 'dist-packages', 'venv', '.private', 'custom-env']) {
    const folder = join(home, segment, 'lib', 'nested')
    mkdirSync(folder, { recursive: true })
    if (segment === 'custom-env') writeFileSync(join(home, segment, 'pyvenv.cfg'), '')
    const note = join(folder, 'README.md')
    writeFileSync(note, 'test')
    assert.throws(() => selectResource(note))
    assert.throws(() => selectResource(folder))
  }
})

test('空工作台没有打开工程时，插件代次变化仍会切断旧线程，切换操作独立决策', async (t) => {
  const { fingerprint } = await import('../agent/research/evidence.mjs')
  const { localBoard } = await import('../agent/permissions/dispatch.mjs')
  const { ctx } = lab(t)
  const board = (version) =>
    localBoard(
      [{ id: 'shapes', enabled: true, name: '演示', generation: version.repeat(32) }],
      {},
      ctx.projectId,
    )
  assert.notEqual(fingerprint(board('a')), fingerprint(board('b')))
  let count = 0
  const auth = gate(ctx, assert.fail, async () => {
    count++
    return 'allow'
  })
  for (const operation of ['repeat', 'repeat', 'replace']) {
    await auth.require({ ...change, operation })
  }
  assert.equal(count, 2)
})

test('外部目录里刚登记的原件换名后仍不能从文本投影恢复', async (t) => {
  const { home, ctx } = lab(t)
  const { resourceAccess } = await import('../agent/permissions/resources.mjs')
  const src = join(home, 'other')
  mkdirSync(src)
  const marker = 'SYNTHETIC_PRIVATE_' + randomUUID()
  const auth = gate(ctx, async () => 'task', assert.fail)
  const env = { refs: new Map([['r', src]]), inputs: new Map(), auth, context: ctx }
  for (const mode of ['list', 'input', 'read']) {
    const original = mode + '.vms'
    writeFileSync(join(src, original), marker)
    await resourceAccess(env, { source: 'r', mode, file: mode === 'list' ? undefined : original })
    const file = mode + '.md'
    renameSync(join(src, original), join(src, file))
    const result = await resourceAccess(env, { source: 'r', mode: 'read', file })
    assert.equal(result.ok, false)
    assert(!JSON.stringify(result).includes(marker))
  }
})

test('独立审核只接收必要范围，超时和工具调用都转人工', async (t) => {
  const { summaryForReview } = await import('../agent/permissions/review.mjs')
  const marker = 'SYNTHETIC_PRIVATE_' + randomUUID()
  const text = takeReferences(
    '只取两个样品的峰数，参考 "/tmp/' + marker + '/file.txt" 不要写文件',
  ).text
  const packet = summaryForReview([marker, text], {
    kind: 'derived',
    fields: ['peaks'],
    samples: ['A', 'B'],
    values: [marker],
    file: marker,
    params: { data: marker },
    document: marker,
  })
  assert(!JSON.stringify(packet).includes(marker))
  assert(!JSON.stringify(packet).includes('src_'))
  assert.deepEqual(packet.operation.fields, ['peaks'])
  const config = { provider: 'deepseek', model: 'deepseek-flash', key: 'sps-local-fixture' }
  const cancel = new AbortController()
  const tools = await review(config, packet, cancel.signal, async () =>
    Response.json({
      output: [
        { type: 'function_call', name: 'approve', arguments: '{"choice":"always"}' },
        { type: 'message', content: [{ type: 'output_text', text: 'allow' }] },
      ],
    }),
  )
  assert.equal(tools, 'ask')
  const time = new AbortController()
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 25000)
    return time.signal
  })
  const sent = Promise.withResolvers()
  const pending = review(config, packet, cancel.signal, async (_url, { signal }) => {
    sent.resolve()
    return new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    )
  })
  await sent.promise
  time.abort(new DOMException('timeout', 'TimeoutError'))
  assert.equal(await pending, 'ask')
})

test('持久批准不会跨供应商或模型恢复，不能在途中扩大为其他项目', async (t) => {
  const { ctx, first, second, settings } = lab(t)
  const grant = { ...change, kind: 'external', label: '普通文件', scope: 'read' }
  await gate(ctx, async () => 'always', assert.fail).require(grant)
  await gate(first(), assert.fail, assert.fail).require(grant)
  let prompts = 0
  for (const fresh of [first('deepseek', 'deepseek-flash'), first('openai', 'gpt-5.4'), second()]) {
    const auth = gate(
      fresh,
      async () => {
        prompts++
        return 'deny'
      },
      assert.fail,
    )
    await assert.rejects(auth.require(grant), { code: 'permission_denied' })
  }
  assert.equal(prompts, 3)
  const allowed = first()
  const auth = gate(allowed, assert.fail, assert.fail)
  await auth.require(grant)
  settings('revoke', { id: settings().grants[0].id })
  assert.throws(() => auth.check(), { code: 'permission_expired' })
  await assert.rejects(gate(first(), async () => 'deny', assert.fail).require(grant), {
    code: 'permission_denied',
  })
})

test('人工审批跨过等待期限，迟到的有效校验值也不能执行', async (t) => {
  const { ctx } = lab(t)
  const { Dispatch } = await import('../agent/permissions/dispatch.mjs')
  let challenge
  const d = new Dispatch({
    context: ctx,
    config: { provider: 'codex' },
    active: { transfers: new AbortController(), prompts: ['只读目录'] },
    emit: (event) => {
      if (event.kind === 'permission') challenge = event
    },
  })
  const request = d.question('permission', { label: 'scope' })
  const { id, proof, expires } = challenge
  t.mock.method(Date, 'now', () => expires + 1)
  d.answer(id, { proof, choice: 'always' })
  await assert.rejects(request, { code: 'approval_timeout' })
  assert.equal(d.answer(id, { proof, choice: 'once' }), false)
  assert.equal(d.pending.size, 0)
})

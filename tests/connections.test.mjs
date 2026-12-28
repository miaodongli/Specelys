import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  connections,
  savedCredential,
  savedKey,
  credentialId,
  modelCapabilities,
} from '../agent/connections.mjs'
import { cacheChatModels, candidates } from '../agent/codex/catalog.mjs'
import { PublicError, Runtime, version as runtimeVersion } from '../agent/codex/runtime.mjs'
import { isCustom, isProvider, validEndpoint, validModelId, validateKey } from '../agent/providers.mjs'

const key = 'sps-local-fixture'
const save = (provider) => connections({ action: 'save', provider, key })
const refresh = (provider) => connections({ action: 'refresh', provider })
const remove = (provider) => connections({ action: 'remove', provider })
const list = () => connections({ action: 'list' })

async function fixture(t) {
  const before = { HOME: process.env.HOME, SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL }
  const temp = realpathSync(tmpdir())
  const home = mkdtempSync(join(temp, 'sps-connections-'))
  const calls = []
  const server = createServer((req, res) => {
    calls.push({ path: req.url, method: req.method, authorization: req.headers.authorization })
    const model = req.url === '/models' ? 'deepseek-flash' : 'gpt-5.4-mini'
    res.end(
      JSON.stringify({
        data: [
          { id: model, owned_by: key },
          { id: model },
          { id: 'text-embedding-3-large' },
          { id: 'dall-e-3' },
          { id: 'tts-1' },
          { id: 'o3-realtime-preview' },
          { id: 'gpt-4o-mini-transcribe' },
          { id: 'gpt-image-1' },
          { id: 'omni-moderation-latest' },
          { id: key },
          { id: 'x-' + key },
          { id: 'sk-hidden' },
          { id: '../bad' },
          null,
        ],
      }),
    )
  })
  t.after(() => {
    server.closeAllConnections()
    server.close()
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    assert.equal(dirname(realpathSync(home)), temp)
    assert.equal(realpathSync(home), home)
    rmSync(home, { recursive: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.HOME = home
  process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:' + server.address().port
  return { home, server, calls, dir: join(home, '.specelys', 'connections') }
}

test('本机目录只列已接入的服务，密钥在第二个进程可读，删除后失效', async (t) => {
  const { home, dir, calls } = await fixture(t)
  assert.deepEqual((await list()).connections, [])
  assert.equal(existsSync(dir), false)
  assert.equal(await savedKey('openai'), undefined)
  assert.equal(calls.length, 0)
  const result = await save('openai')
  const file = join(dir, 'openai.json')
  const onDisk = readFileSync(file, 'utf8')
  if (existsSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe')) {
    assert.equal(JSON.parse(onDisk).storage, 'dpapi')
    assert.equal(onDisk.includes(key), false)
    assert.match(result.storage, /DPAPI/)
  } else {
    assert.equal(JSON.parse(onDisk).storage, 'file')
    assert.match(result.storage, /明文/)
  }
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(JSON.stringify(result).includes(key), false)
  const mini = { efforts: ['none', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'none' }
  assert.deepEqual(modelCapabilities('openai', 'gpt-5.4-mini'), mini)
  assert.deepEqual(result.connections, [
    { provider: 'openai', models: [{ id: 'gpt-5.4-mini', name: 'gpt-5.4-mini', ...mini }] },
  ])
  const id = await credentialId('openai')
  assert.ok(id)
  const module = new URL('../agent/connections.mjs', import.meta.url).href
  const code = [
    'import { savedCredential } from ' + JSON.stringify(module),
    'const row = await savedCredential("openai")',
    'let input = ""; for await (const line of process.stdin) input += line',
    'if (row.key !== input) process.exit(2)',
    'console.log(row.id)',
  ].join('\n')
  const second = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: {
      HOME: home,
      PATH: '/usr/bin:/bin',
      WSL_INTEROP: process.env.WSL_INTEROP,
      SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL,
    },
    encoding: 'utf8',
    input: key,
    timeout: 10000,
  })
  assert.equal(second.status, 0)
  assert.equal(second.stdout.trim(), id)
  assert.equal(await savedKey('deepseek'), undefined)
  assert.deepEqual(await list(), result)
  assert.equal(calls.length, 1)
  await refresh('openai')
  assert.equal(await credentialId('openai'), id)
  await save('openai')
  assert.notEqual(await credentialId('openai'), id)
  assert.deepEqual((await remove('openai')).connections, [])
  assert.equal(existsSync(file), false)
  assert.equal(await savedCredential('openai'), undefined)
})

test('两家并行保存互不覆盖，目录地址固定，拒绝非回环目标、非测试密钥和重定向', async (t) => {
  const { server, calls } = await fixture(t)
  await Promise.all([save('deepseek'), save('openai')])
  assert.equal((await list()).connections.length, 2)
  assert.deepEqual(calls.map((c) => c.path).sort(), ['/models', '/v1/models'])
  assert.ok(calls.every((c) => c.method === 'GET' && c.authorization === 'Bearer ' + key))
  const before = await credentialId('deepseek')
  const testUrl = process.env.SPS_TEST_RESPONSES_URL
  await assert.rejects(
    connections({ action: 'save', provider: 'deepseek', key: 'other-fixture' }),
    PublicError,
  )
  for (const url of [
    'https://example.invalid',
    'http://127.0.0.1:0',
    testUrl + '@example.invalid',
    '',
  ]) {
    process.env.SPS_TEST_RESPONSES_URL = url
    await assert.rejects(save('deepseek'), PublicError)
  }
  process.env.SPS_TEST_RESPONSES_URL = testUrl
  assert.equal(calls.length, 2)
  let redirects = 0
  server.removeAllListeners('request')
  server.on('request', (req, res) => {
    redirects++
    res.writeHead(302, { Location: testUrl + '/v1/models' })
    res.end(key)
  })
  await assert.rejects(save('deepseek'), (e) => e instanceof PublicError && !e.message.includes(key))
  assert.equal(redirects, 1)
  server.removeAllListeners('request')
  server.on('request', (_, res) => {
    res.writeHead(401)
    res.end(key)
  })
  const result = await refresh('deepseek')
  const row = result.connections.find((c) => c.provider === 'deepseek')
  assert.match(row.error, /密钥/)
  assert.equal(JSON.stringify(result).includes(key), false)
  assert.equal(row.models[0].id, 'deepseek-flash')
  assert.equal(await credentialId('deepseek'), before)
  await remove('openai')
  assert.equal(await savedKey('deepseek'), key)
})

test('刷新期间移除连接，迟到的目录不能恢复旧凭据', async (t) => {
  const { server } = await fixture(t)
  await save('deepseek')
  server.removeAllListeners('request')
  const waiting = once(server, 'request')
  const pending = refresh('deepseek')
  const [, reply] = await waiting
  await remove('deepseek')
  reply.end(JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }] }))
  await assert.rejects(pending, PublicError)
  assert.deepEqual((await list()).connections, [])
})

test('ChatGPT 仅通过 SPS 私有登录文件区分账号，离线不发请求，替换账号不继承目录', async (t) => {
  const { home, dir, calls } = await fixture(t)
  const start = t.mock.method(Runtime.prototype, 'start', () => assert.fail('打开菜单不得启动 Runtime'))
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('打开菜单不得出网'))
  const auth = join(home, '.specelys', 'chatgpt', 'auth.json')
  mkdirSync(dirname(auth), { recursive: true, mode: 0o700 })
  writeFileSync(auth, 'fake account A', { mode: 0o600 })
  const id = await credentialId('codex')
  assert.ok(id)
  assert.deepEqual(await savedCredential('codex'), { id })
  const bundled = (await list()).connections[0]
  assert.equal(bundled.provider, 'codex')
  assert.equal(bundled.source, 'bundled')
  assert.equal(bundled.needsRefresh, true)
  assert.equal(bundled.models.length, 13)
  assert.equal(cacheChatModels(id, bundled.models.slice(1), Date.now()), undefined)
  assert.deepEqual(bundled.models[0], { id: '', name: 'ChatGPT 默认', efforts: [] })
  assert.deepEqual(
    bundled.models.filter((m) => m.isDefault).map((m) => m.id),
    ['gpt-6.3-astra'],
  )
  assert.deepEqual(modelCapabilities('codex', ''), { efforts: [] })
  assert.deepEqual(modelCapabilities('codex', 'gpt-6.3-astra'), {
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultEffort: 'low',
  })
  assert.deepEqual(modelCapabilities('codex', 'gpt-5.5'), {
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  })
  mkdirSync(dir, { mode: 0o700 })
  writeFileSync(
    join(dir, 'codex.json'),
    JSON.stringify({
      provider: 'codex',
      id,
      models: [{ id: 'old-model', name: 'Old model' }],
    }),
    { mode: 0o600 },
  )
  const old = (await list()).connections[0]
  assert.equal(old.needsRefresh, true)
  assert.deepEqual(old.models[1], { id: 'old-model', name: 'Old model', efforts: [] })
  unlinkSync(auth)
  assert.equal(await credentialId('codex'), undefined)
  assert.deepEqual((await list()).connections, [])
  writeFileSync(auth, 'fake account B', { mode: 0o600 })
  assert.notEqual(await credentialId('codex'), id)
  assert.deepEqual((await list()).connections[0], bundled)
  const failed = (await refresh('codex')).connections[0]
  assert.deepEqual(failed.models, bundled.models)
  assert.ok(failed.error)
  assert.equal(start.mock.callCount(), 0)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(calls.length, 0)
})

test('私有目录、权限和链接校验在读写前生效', async (t) => {
  const { home, dir, calls } = await fixture(t)
  await assert.rejects(savedKey('../codex'), PublicError)
  await assert.rejects(connections({ action: 'remove', provider: '__proto__' }), PublicError)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o755)
  await assert.rejects(list(), PublicError)
  chmodSync(dir, 0o700)
  const file = join(dir, 'openai.json')
  symlinkSync(join(home, 'outside'), file)
  await assert.rejects(save('openai'), PublicError)
  assert.equal(calls.length, 0)
  assert.equal(existsSync(join(home, 'outside')), false)
  unlinkSync(file)
  writeFileSync(file, 'fake', { mode: 0o644 })
  await assert.rejects(savedKey('openai'), PublicError)
})

test('服务超时给出明确提示，拒绝用错误响应替换本机凭据', async (t) => {
  const { server } = await fixture(t)
  server.removeAllListeners('request')
  server.on('request', () => {})
  const abort = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', () => abort(50))
  await assert.rejects(save('openai'), (e) => e instanceof PublicError && e.message.includes('超时'))
  assert.equal(await savedCredential('openai'), undefined)
})

test(
  'WSL 密文绑定服务商，更换记录的服务商后不能解密',
  {
    skip: !existsSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'),
  },
  async (t) => {
    const { dir, calls } = await fixture(t)
    await save('openai')
    const wrong = JSON.parse(readFileSync(join(dir, 'openai.json'), 'utf8'))
    wrong.provider = 'deepseek'
    writeFileSync(join(dir, 'deepseek.json'), JSON.stringify(wrong), { mode: 0o600 })
    await assert.rejects(savedKey('deepseek'), PublicError)
    const row = (await refresh('deepseek')).connections.find((c) => c.provider === 'deepseek')
    assert.match(row.error, /DPAPI/)
    assert.equal(calls.length, 1)
  },
)

test('DeepSeek 使用实际模型目录的档位与默认值，未知模型不猜强度', async (t) => {
  const { server, calls } = await fixture(t)
  server.removeAllListeners('request')
  server.on('request', (req, res) => {
    calls.push(req.url)
    res.end(
      JSON.stringify({
        data: [
          {
            id: 'deepseek-flash',
            name: 'DeepSeek Flash',
            effort: { supported_levels: ['high', 'max', 'max', 'ultra'], default_level: 'high' },
          },
          {
            id: 'deepseek-other',
            name: key,
            effort: { supported_levels: ['low'], default_level: 'high' },
          },
          { id: 'deepseek-unknown', name: key },
        ],
      }),
    )
  })
  const saved = await save('deepseek')
  const flash = { efforts: ['none', 'high', 'max'], defaultEffort: 'high' }
  assert.deepEqual(saved.connections[0].models, [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', ...flash },
    { id: 'deepseek-other', name: 'deepseek-other', efforts: ['low'] },
    { id: 'deepseek-unknown', name: 'deepseek-unknown', efforts: [] },
  ])
  assert.deepEqual(await list(), saved)
  assert.deepEqual(modelCapabilities('deepseek', 'deepseek-flash'), flash)
  assert.deepEqual(modelCapabilities('deepseek', 'deepseek-unknown'), { efforts: [] })
  assert.deepEqual(calls, ['/models'])
})

test('ChatGPT 已确认的默认模型、缓存时效与原生目录身份校验', async (t) => {
  const { home, dir, calls } = await fixture(t)
  const chat = join(home, '.specelys', 'chatgpt')
  mkdirSync(chat, { recursive: true, mode: 0o700 })
  mkdirSync(dir, { mode: 0o700 })
  writeFileSync(join(chat, 'auth.json'), 'fixture user', { mode: 0o600 })
  const id = await credentialId('codex')
  const models = candidates('codex', [
    {
      model: 'gpt-fixture',
      displayName: 'GPT Fixture',
      isDefault: true,
      description: key,
      supportedReasoningEfforts: ['medium', 'high', 'ultra', 'persistent'].map((reasoningEffort) => ({
        reasoningEffort,
        description: key,
      })),
      defaultReasoningEffort: 'medium',
    },
    { model: 'gpt-hidden', hidden: true },
  ])
  const caps = { efforts: ['medium', 'high'], defaultEffort: 'medium' }
  assert.deepEqual(models, [{ id: 'gpt-fixture', name: 'GPT Fixture', ...caps, isDefault: true }])
  const nativeFile = join(chat, 'models_cache.json')
  const privateFile = join(dir, 'codex.json')
  const native = {
    client_version: runtimeVersion,
    fetched_at: new Date().toISOString(),
    identity: key,
    models: [
      { slug: 'gpt-hidden', visibility: 'hide', priority: 0 },
      {
        slug: 'gpt-fixture',
        display_name: 'GPT Fixture',
        visibility: 'list',
        priority: 1,
        supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }],
        default_reasoning_level: 'medium',
        base_instructions: key,
      },
    ],
  }
  const write = (file, data) => writeFileSync(file, JSON.stringify(data), { mode: 0o600 })
  write(nativeFile, native)
  assert.equal((await list()).connections[0].source, 'bundled')
  const record = cacheChatModels(id, models, Date.parse(native.fetched_at))
  assert.ok(record.nativeBinding)
  assert.equal(JSON.stringify(record).includes(key), false)
  write(privateFile, record)
  const current = (await list()).connections[0]
  assert.equal(current.source, 'cache')
  assert.equal(current.needsRefresh, false)
  assert.deepEqual(current.models, [{ id: '', name: 'ChatGPT 默认', ...caps }, ...models])
  assert.deepEqual(modelCapabilities('codex', ''), caps)
  assert.deepEqual(modelCapabilities('codex', 'gpt-hidden'), { efforts: [] })
  assert.equal(JSON.stringify(current).includes(key), false)
  assert.equal(JSON.stringify(current).includes(record.nativeBinding), false)
  write(privateFile, { ...record, updatedAt: Date.now() - 301000 })
  native.models[1].slug = 'gpt-newer'
  native.models[1].default_reasoning_level = 'high'
  write(nativeFile, native)
  const newer = (await list()).connections[0]
  assert.equal(newer.source, 'native')
  assert.equal(newer.needsRefresh, false)
  assert.equal(newer.models[1].id, 'gpt-newer')
  assert.deepEqual(modelCapabilities('codex', ''), { ...caps, defaultEffort: 'high' })
  for (const invalid of [
    { ...native, identity: 'another user' },
    { ...native, client_version: '0.179.0' },
    null,
  ]) {
    write(nativeFile, invalid)
    const stale = (await list()).connections[0]
    assert.equal(stale.source, 'cache')
    assert.equal(stale.needsRefresh, true)
    assert.deepEqual(stale.models, current.models)
  }
  unlinkSync(nativeFile)
  symlinkSync(privateFile, nativeFile)
  assert.equal((await list()).connections[0].source, 'cache')
  assert.equal(calls.length, 0)
})

const addCustom = (name, baseUrl) =>
  connections({ action: 'save', provider: 'custom', name, baseUrl, key })

test('自定义服务只接受规范公网 HTTPS 根地址和安全的服务、模型标识', async (t) => {
  const { calls } = await fixture(t)
  assert.equal(validEndpoint('HTTPS://Vendor.Example:443/v1/'), 'https://vendor.example/v1')
  assert.equal(
    validEndpoint('https://vendor.example:8443/api/v2/'),
    'https://vendor.example:8443/api/v2',
  )
  assert.equal(validEndpoint('https://vendor.example/'), 'https://vendor.example')
  const bad = [
    undefined,
    null,
    'http://vendor.example/v1',
    'https://user:pass@vendor.example',
    'https://@vendor.example',
    'https://vendor.example/?',
    'https://vendor.example#',
    'https://vendor.example/path?key=test',
    'https://127.1',
    'https://localhost',
    'https://test.localhost',
    'https://pc.local',
    'https://machine',
    'https://0177.0.0.1',
    'https://0x7f000001',
    'https://2130706433',
    'https://0.0.0.0',
    'https://10.0.0.1',
    'https://100.64.0.1',
    'https://169.254.169.254',
    'https://172.31.255.255',
    'https://192.168.9.1',
    'https://224.1.2.3',
    'https://[::1]',
    'https://[::ffff:127.0.0.1]',
    'https://[fe80::1]',
    'https://[fd00::1]',
    'https://[::]',
    'https://[2002:7f00:1::]',
    'https://vendor.example:',
    'https://[2::1]',
    'https://localhost.localdomain',
    'https://vendor.example:0',
    'https://vendor.example:99999',
    'https://vendor.example//host',
    'https://vendor.example/a/../v1',
    'https://vendor.example/%2f',
    'https://vendor.example:443/./',
    'https://vendor.example/--arg "value"',
    'https://vendor.example\\host',
    'https://vendor.example\n-c',
  ]
  for (const url of bad) {
    assert.throws(() => validEndpoint(url), PublicError, String(url))
    await assert.rejects(addCustom('Fixture', url), PublicError)
  }
  for (const name of [null, '', ' ', 'A'.repeat(65), 'a\nb', '<a>', key]) {
    await assert.rejects(addCustom(name, 'https://vendor.example/v1'), PublicError)
  }
  const id = 'custom_' + 'ab'.repeat(16)
  assert.equal(isCustom(id), true)
  assert.ok([id, 'codex', 'deepseek', 'openai'].every(isProvider))
  for (const value of [
    'custom',
    'custom_',
    'custom_' + '0'.repeat(31),
    id.toUpperCase(),
    id + 'x',
    '../openai',
    '__proto__',
  ]) {
    assert.equal(isProvider(value), false)
    await assert.rejects(savedCredential(value), PublicError)
  }
  for (const model of ['vendor/Model-1.0:free', 'deepseek-flash', 'a/b/c'])
    assert.ok(validModelId(model))
  for (const model of [
    '',
    '..',
    'vendor/../bad',
    '/model',
    'vendor/',
    'vendor//m',
    'a --help',
    '-c',
    'a/b"',
  ]) {
    assert.equal(validModelId(model), false)
  }
  assert.equal(validateKey(key), key)
  assert.throws(() => validateKey(key + '\nX-Injected: secret'), PublicError)
  assert.equal(calls.length, 0)
  assert.deepEqual((await list()).connections, [])
})

test('多个自定义服务分别发现模型、刷新、更换和删除，凭据固定到创建时的地址', async (t) => {
  const { server, calls, dir } = await fixture(t)
  server.removeAllListeners('request')
  server.on('request', (req, res) => {
    calls.push({ path: req.url, method: req.method, authorization: req.headers.authorization })
    res.end(
      JSON.stringify({
        data: [
          {
            id: 'vendor/Agent-2',
            name: 'Agent 2',
            effort: {
              supported_levels: ['low', 'medium', 'high', 'ultra'],
              default_level: 'medium',
            },
          },
          { id: 'gpt-5.4-mini', name: key },
          { id: 'deepseek-flash' },
          { id: 'vendor/no-details' },
          { id: 'vendor/embeddings-1' },
          { id: 'vendor/../secret' },
          { id: 'vendor/' },
          { id: '/model' },
        ],
      }),
    )
  })
  const first = await addCustom('服务甲', 'https://Alpha.Example:443/v1/')
  const second = await addCustom('服务乙', 'https://beta.example/gateway')
  const a = first.created
  const b = second.created
  assert.ok(isCustom(a) && isCustom(b))
  assert.notEqual(a, b)
  assert.equal(JSON.stringify(second).includes(key), false)
  const aUrl = 'https://alpha.example/v1'
  const bUrl = 'https://beta.example/gateway'
  const caps = { efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' }
  const expected = [
    { id: 'vendor/Agent-2', name: 'Agent 2', ...caps },
    { id: 'gpt-5.4-mini', name: 'gpt-5.4-mini', efforts: [] },
    { id: 'deepseek-flash', name: 'deepseek-flash', efforts: [] },
    { id: 'vendor/no-details', name: 'vendor/no-details', efforts: [] },
  ]
  const listed = (await list()).connections
  assert.equal(listed.length, 2)
  assert.deepEqual(
    listed.find((c) => c.provider === a),
    { provider: a, name: '服务甲', baseUrl: aUrl, models: expected },
  )
  assert.deepEqual(
    listed.find((c) => c.provider === b),
    { provider: b, name: '服务乙', baseUrl: bUrl, models: expected },
  )
  assert.deepEqual(modelCapabilities(a, 'vendor/Agent-2'), caps)
  assert.deepEqual(modelCapabilities(a, 'gpt-5.4-mini'), { efforts: [] })
  const aId = await credentialId(a)
  const bId = await credentialId(b)
  assert.deepEqual(await savedCredential(a), { id: aId, key, baseUrl: aUrl })
  assert.deepEqual(await savedCredential(b), { id: bId, key, baseUrl: bUrl })
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/v1/models', '/gateway/models'],
  )
  assert.ok(calls.every((c) => c.method === 'GET' && c.authorization === 'Bearer ' + key))
  for (const req of [
    { action: 'save', provider: a, baseUrl: bUrl, key },
    { action: 'refresh', provider: a, baseUrl: bUrl },
    { action: 'save', provider: 'custom_' + '1'.repeat(32), key },
    { action: 'save', provider: 'openai', baseUrl: bUrl, key },
  ])
    await assert.rejects(connections(req), PublicError)
  assert.equal(calls.length, 2)
  await refresh(a)
  assert.equal(await credentialId(a), aId)
  await save(a)
  assert.notEqual(await credentialId(a), aId)
  assert.equal(await credentialId(b), bId)
  assert.deepEqual(
    calls.slice(2).map((c) => c.path),
    ['/v1/models', '/v1/models'],
  )
  const file = join(dir, a + '.json')
  const onDisk = readFileSync(file, 'utf8')
  if (existsSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe')) {
    assert.equal(JSON.parse(onDisk).storage, 'dpapi')
    assert.equal(onDisk.includes(key), false)
  }
  writeFileSync(file, JSON.stringify({ ...JSON.parse(onDisk), baseUrl: bUrl }))
  await assert.rejects(savedCredential(a), PublicError)
  const failure = (await refresh(a)).connections.find((c) => c.provider === a)
  assert.match(failure.error, /地址/)
  assert.equal(calls.length, 4)
  await remove(a)
  assert.equal(await savedCredential(a), undefined)
  assert.deepEqual(await savedCredential(b), { id: bId, key, baseUrl: bUrl })
  await remove(b)
  assert.deepEqual((await list()).connections, [])
})

test('自定义模型目录禁止跟随重定向或把测试密钥发到外部', async (t) => {
  const { server, calls } = await fixture(t)
  server.removeAllListeners('request')
  server.on('request', (req, res) => {
    calls.push(req.url)
    res.writeHead(302, { Location: process.env.SPS_TEST_RESPONSES_URL + '/elsewhere' })
    res.end(key)
  })
  const url = 'https://api.example/v1'
  await assert.rejects(
    addCustom('Fixture', url),
    (e) => e instanceof PublicError && !e.message.includes(key),
  )
  assert.deepEqual(calls, ['/v1/models'])
  await assert.rejects(
    connections({
      action: 'save',
      provider: 'custom',
      name: 'Fixture',
      baseUrl: url,
      key: 'wrong-fixture',
    }),
    PublicError,
  )
  assert.deepEqual(calls, ['/v1/models'])
  assert.deepEqual((await list()).connections, [])
})

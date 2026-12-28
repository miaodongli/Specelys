import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, statSync, rmSync, realpathSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { Session } from '../agent/session.mjs'
import { settings, apiReasoning } from '../agent/codex/runtime.mjs'
import { connections, modelCapabilities, savedKey } from '../agent/connections.mjs'
import { metered, presets } from '../agent/providers.mjs'
import { startChatTransport } from '../agent/codex/chat-transport.mjs'
const key = 'sps-local-fixture'
const services = [
  ['glm', 'glm-5.4', 'low', '/api/paas/v4/chat/completions'],
  ['kimi', 'kimi-k3.1-pro', 'max', '/v1/chat/completions'],
  ['qwen', 'qwen4-max', 'xhigh', '/compatible-mode/v1/chat/completions'],
]
async function setup(t, callback) {
  const root = realpathSync(tmpdir()),
    temp = mkdtempSync(join(root, 'sps-payg-'))
  const original = {
    HOME: process.env.HOME,
    SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL,
  }
  process.env.HOME = temp
  const server = createServer(callback)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:' + server.address().port
  t.after(() => {
    for (const [k, v] of Object.entries(original))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    server.closeAllConnections()
    server.close()
    assert.equal(realpathSync(temp), temp)
    assert.equal(dirname(temp), root)
    rmSync(temp, { recursive: true })
  })
  return temp
}
test(
  '只提供按量 API。三家密钥保存与读取列表都不发请求，凭据不回显、服务不可重定向',
  { timeout: 30000 },
  async (t) => {
    let count = 0
    const root = await setup(t, (_req, res) => {
      count++
      res.end('unexpected')
    })
    for (const [provider, model] of services) {
      assert.doesNotMatch(metered[provider], /coding|plan|token/i)
      assert.ok(presets(provider).length >= 3)
      assert.throws(() => settings({ provider, key, model: 'token-plan' }))
      await assert.rejects(
        connections({ action: 'save', provider, key, baseUrl: 'https://test.example.com/v1' }),
      )
      await assert.rejects(connections({ action: 'save', provider, key: 'not-a-test-key' }))
      const result = await connections({ action: 'save', provider, key })
      assert.equal(await savedKey(provider), key)
      assert.ok(!JSON.stringify(result).includes(key))
      const all = await connections({ action: 'list' })
      assert.deepEqual(all, result)
      assert.ok(
        all.connections.find((x) => x.provider === provider)?.models.some((m) => m.id === model),
      )
      assert.deepEqual(modelCapabilities(provider, model), apiReasoning(provider, model))
      const file = join(root, '.specelys', 'connections', provider + '.json')
      assert.equal(statSync(file).mode & 0o077, 0)
      const record = JSON.parse(readFileSync(file, 'utf8'))
      if (record.storage === 'dpapi') assert.ok(!record.secret.includes(key))
    }
    assert.equal(count, 0)
    for (const [provider] of services) await connections({ action: 'remove', provider })
    assert.equal((await connections({ action: 'list' })).connections.length, 0)
  },
)
for (const [provider, model, effort, route] of services) {
  test(
    provider + ' 真实包内 Core、流式工具往返、档位、无原始思考输出',
    { timeout: 35000 },
    async (t) => {
      const requests = []
      await setup(t, async (req, res) => {
        let input = ''
        for await (const piece of req) input += piece
        requests.push({ path: req.url, auth: req.headers.authorization, data: JSON.parse(input) })
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const emit = (delta, finish_reason = null) =>
          res.write(
            'data: ' + JSON.stringify({ choices: [{ delta, finish_reason, index: 0 }] }) + '\n\n',
          )
        if (requests.length === 1) {
          emit({ role: 'assistant', reasoning_content: 'PRIVATE_THOUGHT' })
          emit({
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'plugin_discover', arguments: '{' },
              },
            ],
          })
          emit({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }, 'tool_calls')
        } else {
          emit({ role: 'assistant', reasoning_content: 'PRIVATE_THOUGHT_2' })
          emit({ content: '本机' })
          emit({ content: '回执正常' }, 'stop')
        }
        res.end('data: [DONE]\n\n')
      })
      let done
      const answer = new Promise((r) => (done = r))
      const events = []
      const session = new Session((m) => {
        events.push(m)
        if (m.kind === 'call')
          session.report({ id: m.id, result: { ok: true, code: 'ok', data: [] } })
        if (['answer', 'error'].includes(m.kind)) done(m)
      })
      t.after(() => session.close())
      await session.turn({ provider, model, effort, key, text: '查询工具并回复' })
      let timer
      const reply = await Promise.race([
        answer,
        new Promise((resolve) => (timer = setTimeout(() => resolve('timeout'), 18000))),
      ])
      clearTimeout(timer)
      assert.deepEqual(reply, { kind: 'answer', text: '本机回执正常' })
      assert.equal(requests.length, 2)
      for (const req of requests) {
        assert.equal(req.path, route)
        assert.equal(req.auth, 'Bearer ' + key)
        assert.equal(req.data.model, model)
        assert.equal(req.data.reasoning_effort, effort)
        assert.ok(req.data.tools.some((v) => v.function.name === 'plugin_call'))
        assert.ok(req.data.tools.some((v) => v.function.name === 'exec_command'))
        assert.ok(req.data.tools.some((v) => v.function.name === 'apply_patch'))
        assert.ok(!JSON.stringify(req.data).includes(key))
      }
      const m = requests[1].data.messages
      assert.equal(m.at(-2).reasoning_content, 'PRIVATE_THOUGHT')
      assert.equal(m.at(-2).tool_calls[0].id, 'call_1')
      assert.equal(m.at(-1).role, 'tool')
      assert.equal(m.at(-1).tool_call_id, 'call_1')
      assert.doesNotMatch(JSON.stringify(events), /PRIVATE_THOUGHT|sps-local-fixture/)
    },
  )
}
test('传输层拒绝网页跨源和无令牌流量，不转发重定向及供应商错误正文', async (t) => {
  let count = 0
  await setup(t, (_req, res) => {
    count++
    res.writeHead(307, { Location: '/redirect' })
    res.end('private')
  })
  const service = await startChatTransport({ provider: 'glm', model: 'glm-5.4', key })
  t.after(() => service.close())
  async function go(headers) {
    const r = await fetch(service.url + '/responses', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'glm-5.4', input: [] }),
    })
    assert.doesNotMatch(await r.text(), /private|sps-local-fixture/)
    return r.status
  }
  assert.equal(await go({}), 403)
  const good = { Authorization: 'Bearer ' + service.token }
  assert.equal(await go({ ...good, Origin: 'https://example.org' }), 403)
  assert.equal(count, 0)
  assert.equal(await go(good), 502)
  assert.equal(count, 1)
})

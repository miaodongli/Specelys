// The model is simulated on 127.0.0.1. SPS, Core, shell and file I/O run unmodified.
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }

const cli = process.env.SPS_CLI || fileURLToPath(new URL('../bin/sps.mjs', import.meta.url))
const apiKey = 'sps-local-fixture'
const state = { plugins: [], private: 'HIDDEN_SPECIMEN' }
const call = (name, call_id, args) => ({
  type: 'function_call',
  id: 'fc_' + call_id,
  name,
  call_id,
  arguments: JSON.stringify(args),
})
const say = (text) => ({
  type: 'message',
  role: 'assistant',
  id: 'msg_' + crypto.randomUUID(),
  status: 'completed',
  content: [{ type: 'output_text', text }],
})
function tree(pid, found = new Map()) {
  if (!pid || found.has(pid)) return found
  const file = '/proc/' + pid
  try {
    const mem = readFileSync(file + '/smaps_rollup', 'utf8').match(/^Pss:\s+(\d+)/m)
    found.set(pid, Number(mem[1]))
    for (const tid of readdirSync(file + '/task')) {
      const children = readFileSync(file + '/task/' + tid + '/children', 'utf8').trim()
      if (children) for (const p of children.split(' ')) tree(+p, found)
    }
  } catch {
    /* Child may have just exited. */
  }
  return found
}
function pss(pid) {
  return Math.round(([...tree(pid).values()].reduce((a, b) => a + b, 0) / 1024) * 10) / 10
}
test(
  '安装版无科研插件也能执行、纠错、追加、打断，API 两路同用包内 Core',
  { timeout: 40000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'sps-test-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const requests = []
    const replies = [
      call('exec_command', 'bad', { cmd: 'python3 -c "assert 3*7==20"' }),
      call('exec_command', 'fix', {
        cmd: "python3 -c \"assert 3*7==21; open('answer.txt','w').write('okay21')\"; cat answer.txt; pwd; test -z \"$SPS_PROVIDER_KEY\" && echo KEY_CLEAR; if ls /private 2>/dev/null; then echo LEAK; else echo PRIVATE_DENIED; fi",
      }),
      call('plugin_discover', 'status', {}),
      say('第一次复核'),
      call('exec_command', 'again', { cmd: 'cat answer.txt' }),
      say('第二次复核'),
      call('plugin_discover', 'stop', {}),
      call('exec_command', 'fresh', { cmd: 'test ! -f answer.txt && echo NEW_WORKSPACE' }),
      say('{"actions":[{"tool":"plugin_discover"}]}'),
      say('API 恢复默认'),
      say('关闭思考'),
      say('快速检查'),
      say('默认核对'),
      say('未声明强度'),
      call('exec_command', 'simulate', {
        cmd: `mkdir -p sim/nested && python3 - <<'PY'
for i, path in enumerate(['/work/sim/a.csv','sim/nested/b.csv','sim/nested/c.csv']):
    with open(path, 'w') as f:
        for j in range(14000):
            f.write(f"{400+j/4:.2f},{(j+i+1)/100000:.6f}\\n")
PY`,
      }),
      call('plugin_call', 'retry', {
        files: ['/work/sim/a.csv', 'missing.csv'],
        plugin: 'batch',
        operation: 'load',
      }),
      call('plugin_call', 'generated', {
        files: ['/work/sim/a.csv', 'sim/nested/b.csv', './sim/nested/c.csv'],
        plugin: 'batch',
        operation: 'load',
      }),
      say('三份表格已生成，插件不可用。'),
    ]
    const server = createServer(async (req, res) => {
      let raw = ''
      for await (const c of req) raw += c
      const item = replies[requests.length]
      requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) })
      if (!item) {
        res.writeHead(400).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const id = 'resp_' + requests.length
      for (const ev of [
        { type: 'response.created', response: { id, status: 'in_progress' } },
        { type: 'response.output_item.added', output_index: 0, item },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, status: 'completed', output: [item] } },
      ])
        res.write('data: ' + JSON.stringify(ev) + '\n\n')
      res.end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const env = {
      HOME: home,
      PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      SPS_PORT: '0',
      SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:' + server.address().port,
    }
    assert.equal(
      execFileSync(cli, ['--version'], { encoding: 'utf8', env }).trim(),
      manifest.version,
    )
    const start = performance.now()
    const child = spawn(cli, ['web', '--no-open'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    t.after(async () => {
      if (child.exitCode == null) {
        child.kill()
        await once(child, 'exit')
      }
    })
    const [chunk] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) })
    const base = chunk.toString().match(/http:\/\/127.0.0.1:\d+/)[0]
    const stats = { webMs: Math.round(performance.now() - start), idleMiB: pss(child.pid) }
    const before = tree(child.pid)
    assert.equal(before.size, 2)
    const headers = { 'X-SPS': 'workbench', Origin: base, 'Content-Type': 'application/json' }
    const post = (url, data) =>
      fetch(base + '/api/agent' + url, {
        method: 'POST',
        headers,
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(16000),
      })
    const status = await fetch(base + '/api/status', { headers })
    assert.deepEqual((await status.json()).plugins, [])
    let session = crypto.randomUUID()
    let provider = 'deepseek'
    const chunks = []
    let effort, model
    const run = async (text, handle = () => assert.fail('unexpected tool')) => {
      const resp = await post('', { provider, session, text, state, key: apiKey, effort, model })
      assert.equal(resp.status, 200)
      let last
      for await (const line of createInterface({
        input: Readable.fromWeb(resp.body),
        crlfDelay: Infinity,
      })) {
        last = JSON.parse(line)
        assert.notEqual(last.kind, 'error', last.text)
        if (last.kind === 'artifact') chunks.push(last)
        if (last.kind === 'call') await handle(last)
      }
      return last
    }
    const active = performance.now()
    let peak = 0
    const monitor =
      process.env.SPS_MEASURE &&
      setInterval(() => {
        peak = Math.max(peak, pss(child.pid))
      }, 25)
    t.after(() => clearInterval(monitor))
    let callCount = 0
    const first = await run('初次检查', async ({ id, tool }) => {
      callCount++
      assert.equal(tool, 'plugin_discover')
      assert.equal((await post('/steer', { session, text: '追加复核指令' })).status, 204)
      const report = { id, result: { state, ok: false, code: 'stale', log: 'HIDDEN_SPECIMEN' } }
      assert.equal((await post('/report', report)).status, 204)
      assert.equal((await post('/report', report)).status, 409)
    })
    stats.coldTurnMs = Math.round(performance.now() - active)
    stats.conversationMiB = pss(child.pid)
    assert.equal(first.text, '第一次复核')
    assert.equal(callCount, 1)
    effort = 'max'
    assert.equal((await run('再核对')).text, '第二次复核')
    effort = undefined
    let late
    await run('等我取消', async ({ id }) => {
      late = id
      assert.equal((await post('/close', { session })).status, 204)
    })
    assert.ok(late)
    assert.equal(
      (await post('/report', { id: late, result: { state, ok: true, code: 'ok' } })).status,
      409,
    )
    for (let i = 0; i < 50 && tree(child.pid).size !== 2; ++i) await wait(50)
    assert.equal(tree(child.pid).size, 2)
    stats.closedMiB = pss(child.pid)
    session = crypto.randomUUID()
    provider = 'openai'
    effort = 'xhigh'
    const answer = await run('独立会话')
    assert.equal(answer.kind, 'answer')
    assert.match(answer.text, /actions/)
    effort = undefined
    assert.equal((await run('还原默认强度')).text, 'API 恢复默认')
    assert.equal((await post('/close', { session })).status, 204)
    provider = 'deepseek'
    model = 'deepseek-v4-pro'
    session = crypto.randomUUID()
    effort = 'none'
    assert.equal((await run('不思考')).text, '关闭思考')
    effort = 'low'
    assert.equal((await run('低强度')).text, '快速检查')
    effort = undefined
    assert.equal((await run('回到默认')).text, '默认核对')
    assert.equal((await post('/close', { session })).status, 204)
    provider = 'openai'
    model = 'gpt-6.3-astra-unknown-fixture'
    session = crypto.randomUUID()
    assert.equal((await run('未声明强度')).text, '未声明强度')
    assert.equal((await post('/close', { session })).status, 204)
    const unknown = model
    provider = 'deepseek'
    model = 'deepseek-flash'
    session = crypto.randomUUID()
    const simulation = await run('创建三份表格并交给工作台', async ({ id, tool, args }) => {
      assert.equal(tool, 'plugin_call')
      assert.deepEqual(args, {
        files: ['a.csv', 'b.csv', 'c.csv'],
        origin: 'generated',
        plugin: 'batch',
        operation: 'load',
      })
      assert.equal(chunks.length, 9)
      assert.ok(chunks.every((chunk) => chunk.id === id && chunk.data.length <= 128 * 1024))
      for (let index = 0; index < 3; index++) {
        const buffers = chunks
          .filter((chunk) => chunk.index === index)
          .map((chunk) => Buffer.from(chunk.data, 'base64'))
        assert.deepEqual(
          buffers.map((buf) => buf.length),
          [98304, 98304, 38992],
        )
        const rows = Buffer.concat(buffers).toString('utf8').trim().split('\n')
        assert.equal(rows.length, 14000)
        assert.equal(rows[0], '400.00,0.0000' + (index + 1) + '0')
        assert.equal(rows.at(-1), '3899.75,' + ((14000 + index) / 100000).toFixed(6))
      }
      // This test deliberately has no plugin. Verify the failed receipt
      // reaches the same Core turn and does not get turned into a success.
      const result = { ok: false, code: 'plugin_missing', state, path: 'HIDDEN_SPECIMEN' }
      assert.equal((await post('/report', { id, result })).status, 204)
    })
    assert.match(simulation.text, /插件不可用/)
    assert.equal((await post('/close', { session })).status, 204)
    if (monitor) t.diagnostic(JSON.stringify({ ...stats, sampledPeakMiB: peak }))
    assert.equal(requests.length, replies.length)
    const efforts = [
      'high',
      'high',
      'high',
      'high',
      'max',
      'max',
      'high',
      'xhigh',
      'xhigh',
      'none',
      'none',
      'low',
      'high',
      undefined,
      'high',
      'high',
      'high',
      'high',
    ]
    assert.deepEqual(
      requests.map((r) => r.body.reasoning?.effort),
      efforts,
    )
    assert.match(JSON.stringify(requests[9].body.input), /独立会话/)
    assert.match(JSON.stringify(requests[12].body.input), /快速检查/)
    for (const [index, r] of requests.entries()) {
      assert.equal(r.auth, 'Bearer ' + apiKey)
      assert.equal(r.url, '/responses')
      const expected =
        index < 7
          ? 'deepseek-flash'
          : index < 10
            ? 'gpt-5.4-mini'
            : index < 13
              ? 'deepseek-v4-pro'
              : index === 13
                ? unknown
                : 'deepseek-flash'
      assert.equal(r.body.model, expected)
      assert.equal(r.body.stream, true)
      assert.ok(!Object.hasOwn(r.body, 'reasoning_effort'))
      // The pinned runtime may omit a built-in for a given model. No new tool
      // is allowed to appear just because a local extension was installed.
      // A native web search entry has a type but no function name.
      const names = r.body.tools
        .filter((tool) => !(tool.type === 'web_search' && tool.name === undefined))
        .map((tool) => tool.name)
      const builtins = new Set(['exec_command', 'write_stdin', 'apply_patch', 'view_image'])
      assert.ok(names.includes('exec_command'))
      assert.deepEqual(names.filter((name) => !builtins.has(name)).sort(), [
        'plugin_call',
        'plugin_discover',
      ])
      assert.doesNotMatch(JSON.stringify(r.body), /HIDDEN_SPECIMEN|sps-local-fixture/)
      if (index >= 7)
        assert.doesNotMatch(JSON.stringify(r.body), /初次检查|追加复核指令|第一次复核/)
    }
    const output = (i, id) =>
      requests[i].body.input.find((x) => x.type === 'function_call_output' && x.call_id === id)
        ?.output
    assert.match(output(1, 'bad'), /AssertionError/)
    assert.match(output(2, 'fix'), /okay21\/work\nKEY_CLEAR\nPRIVATE_DENIED/)
    assert.equal(JSON.parse(output(3, 'status')).code, 'stale')
    assert.match(JSON.stringify(requests[3].body.input), /追加复核指令/)
    assert.match(output(5, 'again'), /okay21/)
    assert.match(output(8, 'fresh'), /NEW_WORKSPACE/)
    assert.match(output(15, 'simulate'), /code 0/)
    const failed = JSON.parse(output(16, 'retry'))
    assert.equal(failed.code, 'missing_files')
    assert.equal(failed.index, 1)
    assert.ok(failed.hint)
    assert.equal(JSON.parse(output(17, 'generated')).code, 'plugin_missing')
    for (const result of [output(16, 'retry'), output(17, 'generated')])
      assert.doesNotMatch(result, /missing\.csv|\/work|nested|HIDDEN_SPECIMEN|400\.00,0\.000010/)
    assert.doesNotMatch(JSON.stringify(requests), /400\.00,0\.000010/)
    assert.deepEqual(readdirSync(home), [])
  },
)

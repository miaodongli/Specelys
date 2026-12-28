// Linux, installed package only. Isolated HOME, synthetic files, local SSE, no model credentials.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import {
  realpathSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
const cli = realpathSync(process.argv[2])
const pkg = dirname(dirname(cli))
const details = process.argv.includes('--detail')
const sample = () => performance.now()
const elapsed = (start) => Math.round((sample() - start) * 10) / 10
const measurements = {
  version: JSON.parse(readFileSync(join(pkg, 'package.json'))).version,
  node: process.version,
  loops: [],
  copies: [],
}
const root = realpathSync(tmpdir())
const home = mkdtempSync(join(root, 'sps-linux-benchmark-'))
process.env.HOME = home
function tree(pid, map = new Map()) {
  if (map.has(pid)) return map
  const dir = '/proc/' + pid
  try {
    map.set(pid, Number(/^Pss:\s+(\d+)/m.exec(readFileSync(dir + '/smaps_rollup', 'utf8'))[1]))
    for (const tid of readdirSync(dir + '/task')) {
      const children = readFileSync(dir + '/task/' + tid + '/children', 'utf8').trim()
      if (children) for (const p of children.split(' ')) tree(+p, map)
    }
  } catch {
    /* process already exited */
  }
  return map
}
const mem = (t) => Math.round([...t.values()].reduce((a, b) => a + b, 0) / 102.4) / 10
const researchIdle = process.argv.includes('--research-idle')
const observations = []
let count = 0
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  assert.equal(req.headers.authorization, 'Bearer sps-local-fixture')
  if (req.method === 'GET' && req.url === '/models') {
    return res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'deepseek-flash' }] }))
  }
  assert.ok(!body.includes('NEVER_IN_PROMPT'))
  if (researchIdle) {
    const packet = JSON.parse(body)
    observations.push({ hasGoal: body.includes('RESTORE_GOAL_672'), key: packet.prompt_cache_key })
  }
  const id = 'resp_' + ++count
  const item = {
    type: 'message',
    id: 'msg_' + count,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: 'ok' }],
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const e of [
    { type: 'response.created', response: { id, status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, status: 'completed', output: [item] } },
  ])
    res.write('data: ' + JSON.stringify(e) + '\n\n')
  res.end()
})
async function trial(automatic) {
  const row = {}
  let phase = 'startup'
  const byPhase = {}
  const peaks = {}
  // Only record process names from the controlled subtree, never arguments,
  // environment values or memory contents. PSS is sampled, not an atomic sum.
  function breakdown(processes) {
    const groups = {}
    for (const [pid, kib] of processes) {
      let name = 'exited'
      try {
        name = readFileSync('/proc/' + pid + '/comm', 'utf8').trim()
      } catch {
        // Short-lived helpers may have exited since smaps_rollup was read.
      }
      groups[name] = (groups[name] ?? 0) + kib
    }
    return groups
  }
  const env = {
    HOME: home,
    PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    SPS_PORT: '0',
    SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:' + server.address().port,
  }
  const seen = new Set()
  let monitor,
    peak = 0,
    maxChildren = 0
  const start = sample()
  const child = spawn(cli, ['web', '--no-open'], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  const exit = once(child, 'exit')
  try {
    const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) })
    row.webMs = elapsed(start)
    const base = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    const post = async (suffix, data) => {
      const url = suffix === '/library' ? base + '/api/library' : base + '/api/agent' + suffix
      const res = await fetch(url, {
        method: 'POST',
        headers: { Origin: base, 'X-SPS': 'workbench', 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(30000),
      })
      const raw = await res.text()
      assert.ok(res.ok, 'local request rejected ' + res.status)
      if (suffix === '/library' || suffix === '/connections')
        assert.ok(!JSON.parse(raw).error, 'setup failed')
      if (!suffix) assert.equal(JSON.parse(raw.trim().split('\n').at(-1)).text, 'ok')
    }
    await sleep(100)
    const inspect = () => {
      const processes = tree(child.pid)
      for (const pid of processes.keys()) seen.add(pid)
      const current = mem(processes)
      peak = Math.max(current, peak)
      if (current > (byPhase[phase] ?? 0)) {
        byPhase[phase] = current
        if (details) peaks[phase] = breakdown(processes)
      }
      maxChildren = Math.max(maxChildren, processes.size)
      return current
    }
    row.idleMiB = inspect()
    monitor = setInterval(inspect, details ? 20 : 40)
    const a = crypto.randomUUID(),
      b = crypto.randomUUID()
    const named = automatic && researchIdle
    const scope = { model: 'deepseek-flash', provider: 'deepseek', projectId: '' }
    if (named) {
      await post('/connections', {
        action: 'save',
        provider: scope.provider,
        key: 'sps-local-fixture',
      })
      for (const id of [a, b]) {
        await post('/library', {
          action: 'saveChat',
          chat: { ...scope, id, updated: 1, messages: [{ role: 'you', text: '合成测试' }] },
        })
      }
      await post('/library', {
        action: 'research',
        op: 'add',
        ...scope,
        conversationId: a,
        epoch: 0,
        kind: 'purpose',
        text: 'RESTORE_GOAL_672',
      })
    }
    const ask = (session) =>
      post('', {
        provider: 'deepseek',
        session,
        ...(named ? { ...scope, conversationId: session } : {}),
        key: 'sps-local-fixture',
        text: '本机测试',
        state: { plugins: [] },
      })
    let then = sample()
    await ask(a)
    row.firstMs = elapsed(then)
    row.agentMiB = inspect()
    phase = 'warm'
    then = sample()
    await ask(a)
    row.warmMs = elapsed(then)
    phase = 'pair'
    then = sample()
    await Promise.all([ask(a), ask(b)])
    row.pairMs = elapsed(then)
    inspect()
    await sleep(100)
    clearInterval(monitor)
    row.peakMiB = peak
    row.pairPeakMiB = byPhase.pair
    if (details) {
      row.phasePeakMiB = byPhase
      row.peakByProcessKiB = peaks
    }
    row.processPeak = maxChildren
    then = sample()
    if (!automatic) await Promise.all([a, b].map((session) => post('/close', { session })))
    while (tree(child.pid).size > 2 && elapsed(then) < (automatic ? 646000 : 9000))
      await sleep(automatic ? 1000 : 50)
    row[automatic ? 'automaticMs' : 'closeMs'] = elapsed(then)
    row.recoveredMiB = mem(tree(child.pid))
    assert.equal(tree(child.pid).size, 2)
    if (named) {
      assert.ok(row.automaticMs >= 590000)
      const [initial, second, ...rest] = observations.slice(-4)
      assert.ok(initial.hasGoal && second.hasGoal && initial.key && initial.key === second.key)
      assert.equal(rest.filter((x) => x.hasGoal).length, 1)
      await ask(a)
      const again = observations.at(-1)
      assert.ok(again.hasGoal && again.key && again.key !== initial.key)
      row.recoveredInNewCore = true
      await post('/close', { session: a })
      await sleep(200)
    }
  } finally {
    clearInterval(monitor)
    if (child.exitCode === null) child.kill()
    await exit
    await sleep(180)
    row.residual = [...seen].filter((pid) => existsSync('/proc/' + pid)).length
  }
  assert.equal(row.residual, 0)
  console.error(JSON.stringify(row))
  measurements.loops.push(row)
}
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { Workspace } = await import(pathToFileURL(join(pkg, 'agent/artifacts.mjs')))
  const { ProjectView } = await import(pathToFileURL(join(pkg, 'agent/project-view.mjs')))
  const folder = join(home, 'sample')
  mkdirSync(folder)
  for (let i = 0; i < 128; i++)
    writeFileSync(join(folder, i + '.md'), 'abc123\n'.repeat(4681) + '\n')
  for (let i = 0; i < 16; i++)
    writeFileSync(join(folder, i + '.csv'), 'NEVER_IN_PROMPT\n' + '0,0\n'.repeat(8192))
  for (let i = 0; i < 6; i++) {
    const ws = new Workspace(folder)
    const v = new ProjectView(ws, () => {})
    try {
      let then = sample()
      v.refresh()
      const createMs = elapsed(then)
      assert.equal(readdirSync(v.shell.path).length, 128)
      assert.ok(!existsSync(join(v.shell.path, '0.csv')))
      then = sample()
      v.refresh()
      measurements.copies.push({ createMs, refreshMs: elapsed(then) })
    } finally {
      v.close()
      ws.close()
    }
  }
  for (let i = 0; i < 5; i++) await trial(false)
  if (researchIdle || process.argv.includes('--idle')) await trial(true)
  measurements.requests = count
  assert.equal(count, measurements.loops.length * 4 + (researchIdle ? 1 : 0))
  console.log(JSON.stringify(measurements, null, 2))
} finally {
  server.closeAllConnections()
  server.close()
  assert.equal(realpathSync(home), home)
  assert.equal(dirname(home), root)
  rmSync(home, { recursive: true, force: true })
}

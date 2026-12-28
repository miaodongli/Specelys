// Manual Chrome acceptance with a real installed launcher, isolated HOME and
// a deterministic loopback model. This fixture does not control any browser.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  copyFileSync,
  writeFileSync,
  appendFileSync,
  readdirSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { createServer } from 'node:http'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
process.umask(0o077)
const [cli, base, catalog, syntheticVms] = process.argv.slice(2)
const root = realpathSync(base)
const home = mkdtempSync(join(root, 'chrome-')),
  project = join(home, '合成实验')
const entry = realpathSync(cli)
const version = JSON.parse(readFileSync(join(dirname(entry), '../package.json'), 'utf8')).version
assert(
  readFileSync(join(dirname(entry), '../agent/codex/runtime.mjs'), 'utf8').includes(
    'sps-local-fixture',
  ),
)
mkdirSync(project)
const log = (data) =>
  appendFileSync(
    join(home, 'checks.jsonl'),
    JSON.stringify({ time: new Date().toISOString(), ...data }) + '\n',
  )
const marker = randomUUID()
writeFileSync(join(project, '未分类.csv'), 'X,Y\n4000,0.17239\n400,0.28193\n' + marker)
writeFileSync(join(project, '读我.md'), '这是一份普通文档。\n')
writeFileSync(join(project, '普通.txt'), 'TEXT_READ_OK\n')
writeFileSync(join(project, 'hello.py'), 'print("CODE_OK")\n')
const series = ['Wavenumber (cm-1),Absorbance']
for (let i = 0; i <= 3600; i++) {
  const x = 4000 - i,
    y =
      0.09 +
      0.000001 * i +
      Math.exp(-((x - 1740) ** 2) / 500) +
      0.5 * Math.exp(-((x - 2950) ** 2) / 1300)
  series.push(x + ',' + y.toFixed(9))
}
writeFileSync(join(project, '合成.csv'), series.join('\n'))
if (syntheticVms) copyFileSync(syntheticVms, join(project, '合成.vms'))
const forbidden = [marker, '0.17239', '0.28193', ...series.slice(1, 5), ...series.slice(-4)]
let count = 0,
  running = 0,
  maxRequests = 0
const shell = {
  name: 'exec_command',
  args: {
    cmd: 'head -n 5 合成.csv 未分类.csv 合成.vms 2>/dev/null || echo DATA_BLOCKED; python3 hello.py; cat 普通.txt; echo TEXT_EDIT_OK >> 普通.txt; cat 读我.md; echo "普通文件已编辑" >> 读我.md',
  },
}
const op = (plugin, operation, params = {}, files) => ({
  name: 'plugin_call',
  args: { plugin, operation, params, files },
})
const steps = [
  shell,
  { name: 'plugin_discover', args: { inputs: true } },
  { name: 'plugin_discover', args: {} },
  op('ghostftir', 'import', { kind: 'absorbance' }, ['合成.csv']),
  op('ghostftir', 'peaks', { minSpacing: 30 }),
  op('ghostftir', 'read', { section: 'points' }),
  op('ghostftir', 'read', { section: 'summary' }),
  op('ghostftir', 'read', { section: 'peaks' }),
  ...(syntheticVms
    ? [op('ghostxps', 'import', {}, ['合成.vms']), op('ghostxps', 'read', { section: 'summary' })]
    : []),
]
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer sps-local-fixture')
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          data: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-5.5' }, { id: 'gpt-5.4-mini' }],
        }),
      )
      return
    }
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw),
      n = ++count
    const hits = forbidden.filter((s) => raw.includes(s)).length
    const input = body.input ?? body.messages
    const user = input.findLastIndex(
      (v) => v.role === 'user' && JSON.stringify(v.content).includes('request'),
    )
    const question = JSON.stringify(input[user]?.content)
    const outputs = input
      .slice(user + 1)
      .filter((v) => v.type === 'function_call_output' || v.role === 'tool')
    const stage = outputs.length,
      last = outputs.at(-1)
    const tag = question?.includes('并发甲')
      ? '甲'
      : question?.includes('并发乙')
        ? '乙'
        : question?.includes('隔离验收')
          ? '文件'
          : question?.includes('未分类')
            ? '问'
            : '回声'
    const step =
      tag === '文件'
        ? steps[stage]
        : tag === '问' && stage === 0
          ? op('ghostftir', 'import', { kind: 'absorbance' }, ['未分类.csv'])
          : null
    const result = last?.output ?? last?.content
    writeFileSync(join(home, 'outbound-' + n + '.json'), raw)
    running++
    maxRequests = Math.max(running, maxRequests)
    log({
      n,
      tag,
      phase: 'start',
      stage,
      hits,
      model: body.model,
      effort: body.reasoning?.effort ?? body.reasoning_effort,
      running,
      maxRequests,
      path: req.url,
      tool: step?.name,
      receipt: result?.slice(0, 500),
    })
    const finished = () => {
      running--
      log({ n, tag, phase: 'end', running })
    }
    res.once('close', finished)
    if (hits) throw Error('source marker in model payload')
    if (tag === '甲' || tag === '乙') await wait(tag === '甲' ? 55000 : 22000)
    else await wait(280)
    if (res.destroyed) return
    const answer =
      tag === '文件'
        ? '已完成隔离验收。请核对本机回执与[读我.md](sandbox:/work/读我.md)。'
        : tag === '问'
          ? '未分类.csv 是什么类型的数据？请说明两列分别代表什么。'
          : tag === '回声'
            ? '回声测试已完成。'
            : '并发' + tag + '的独立回复。'
    if (body.messages) {
      res.writeHead(200, { 'Content-type': 'text/event-stream' })
      res.end(
        'data: ' +
          JSON.stringify({
            choices: [
              { index: 0, delta: { role: 'assistant', content: answer }, finish_reason: 'stop' },
            ],
          }) +
          '\n\ndata: [DONE]\n\n',
      )
      return
    }
    const id = 'resp_' + n
    const item = step
      ? {
          type: 'function_call',
          id: 'fc_' + n,
          name: step.name,
          call_id: 'call_' + n,
          arguments: JSON.stringify(step.args),
        }
      : {
          type: 'message',
          id: 'msg_' + n,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: answer }],
        }
    const summary = {
      type: 'reasoning',
      id: 'rs_' + n,
      summary: [{ type: 'summary_text', text: '正在核对本机工具的执行结果。' }],
      content: [{ type: 'reasoning_text', text: 'PRIVATE_REASONING' }],
    }
    const out = stage === 0 && tag === '回声' ? [summary, item] : [item]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const emit = (value) => res.write('data: ' + JSON.stringify(value) + '\n\n')
    emit({ type: 'response.created', response: { id, status: 'in_progress' } })
    for (const [output_index, entry] of out.entries()) {
      emit({ type: 'response.output_item.added', output_index, item: entry })
      emit({ type: 'response.output_item.done', output_index, item: entry })
    }
    emit({ type: 'response.completed', response: { id, status: 'completed', output: out } })
    res.end()
  } catch (e) {
    log({ error: e.message.slice(0, 120) })
    res.writeHead(400).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const app = spawn(entry, ['web', '--no-open'], {
  cwd: home,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: {
    HOME: home,
    PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    SPS_PORT: '0',
    LANG: 'C.UTF-8',
    WSL_INTEROP: process.env.WSL_INTEROP,
    ...(catalog ? { SPS_PLUGIN_CATALOG: catalog } : {}),
    SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:' + server.address().port,
  },
})
app.on('exit', () => {
  server.close()
  server.closeAllConnections()
})
process.on('SIGTERM', () => app.kill())
const data = await once(app.stdout, 'data')
const url = data[0].toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
assert(url)
const api = async (route, body) => {
  const r = await fetch(url + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-SPS': 'workbench', Origin: url, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const value = await r.json()
  if (!r.ok || value.error) throw Error('test setup ' + route + ' ' + r.status + ' ' + value.error)
  return value
}
const { id } = await api('library', { action: 'addProject', path: project })
await api('agent/connections', { action: 'save', provider: 'openai', key: 'sps-local-fixture' })
const choice = { provider: 'openai', model: 'gpt-6.3-astra' }
await api('library', {
  action: 'preference',
  preference: { projectId: id, ...choice, tuning: [{ ...choice, effort: 'max' }] },
})
const ready = { home, project, id, url, version, launcher: app.pid }
writeFileSync(join(root, 'latest.json'), JSON.stringify(ready))
console.log(JSON.stringify(ready))
const get = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}
let peak = 0
function sample() {
  const seen = new Set()
  let total = 0,
    rss = 0
  function visit(pid) {
    if (!pid || seen.has(pid)) return
    seen.add(pid)
    const mem = get('/proc/' + pid + '/smaps_rollup')
    total += Number(mem.match(/^Pss:\s+(\d+)/m)?.[1] ?? 0)
    rss += Number(mem.match(/^Rss:\s+(\d+)/m)?.[1] ?? 0)
    try {
      for (const tid of readdirSync('/proc/' + pid + '/task'))
        for (const child of get('/proc/' + pid + '/task/' + tid + '/children')
          .trim()
          .split(/\s+/))
          visit(child)
    } catch {}
  }
  visit(String(app.pid))
  if (total > 0) {
    peak = Math.max(peak, total)
    appendFileSync(
      join(home, 'memory.csv'),
      [Date.now(), count, running, seen.size, total, rss, peak].join(',') + '\n',
    )
  }
}
writeFileSync(
  join(home, 'memory.csv'),
  'utc_ms,requests,inflight,processes,pss_KiB,rss_KiB,peak_pss_KiB\n',
)
setInterval(sample, 500).unref()

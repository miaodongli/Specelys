// Installed package, local synthetic provider, disposable HOME.
// Pass an optional absolute js-tiktoken ESM path for a reproducible JSON estimate.
// No dependency on a tokenizer in the application or its installation.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const pkg = dirname(dirname(realpathSync(process.argv[2])))
const version = JSON.parse(readFileSync(join(pkg, 'package.json'))).version
const parent = realpathSync(tmpdir()),
  home = mkdtempSync(join(parent, 'sps-context-bench-'))
const results = { version }
const key = 'sps-local-fixture',
  identity = 'synthetic-benchmark'
const data = {
  projectId: '',
  provider: 'openai',
  model: 'gpt-5.4-mini',
  conversationId: crypto.randomUUID(),
  state: { plugins: [] },
}
const db = join(home, '.specelys/library.sqlite')
const requests = []
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer ' + key)
  let content = ''
  for await (const chunk of req) content += chunk
  const body = JSON.parse(content)
  requests.push(body)
  const id = 'resp_' + requests.length
  const item = {
    type: 'message',
    role: 'assistant',
    id: 'msg_' + requests.length,
    status: 'completed',
    content: [{ type: 'output_text', text: '已核对。' }],
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const event of [
    { type: 'response.created', response: { id, status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, status: 'completed', output: [item] } },
  ])
    res.write('data: ' + JSON.stringify(event) + '\n\n')
  res.end()
})
const elapsed = (t) => Number((performance.now() - t).toFixed(3))
function stats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b)
  const pct = (q) => sorted[Math.ceil(q * sorted.length) - 1]
  return { n: samples.length, median: pct(0.5), p95: pct(0.95) }
}
let session
try {
  process.env.HOME = home
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:' + server.address().port
  const { prepareContext, library, researchCall } = await import(
    pathToFileURL(join(pkg, 'agent/library.mjs'))
  )
  const { Session } = await import(pathToFileURL(join(pkg, 'agent/session.mjs')))
  const text = '请核对当前研究条件。'
  const chat = { ...data, id: data.conversationId, updated: 1, messages: [{ role: 'you', text }] }
  library({ action: 'saveChat', chat })
  const context = () => prepareContext(data, identity)
  const size = () => statSync(db).size
  results.emptyBytes = size()
  let pending
  const startSession = () =>
    new Session((e) => {
      if (e.kind === 'answer') pending.resolve(e.text)
      if (e.kind === 'error') pending.reject(Error(e.text))
    })
  const ask = async () => {
    const before = requests.length
    pending = Promise.withResolvers()
    const start = performance.now()
    await session.turn({ ...data, key, text }, context())
    await pending.promise
    assert.equal(requests.length, before + 1)
    return elapsed(start)
  }
  const samples = []
  function measure(n) {
    const times = []
    let last
    for (let i = 0; i < 61; i++) {
      const start = performance.now()
      last = context()
      if (i) times.push(elapsed(start))
    }
    samples.push({
      notes: n,
      bytes: size(),
      prepareMs: stats(times),
      layerChars: JSON.stringify(last.layers ?? {}).length,
      more: last.layers?.more ?? false,
    })
  }
  measure(0)
  session = startSession()
  results.coldMs = await ask()
  const warm = []
  for (let i = 0; i < 8; i++) warm.push(await ask())
  results.warmMs = stats(warm)
  results.nineTurnsBytes = size()
  session.close()
  results.data = []
  if (researchCall) {
    const seed = [
      ['purpose', '比较合成材料的耐光性'],
      ['identity', '甲是遮光对照'],
      ['identity', '乙是光照处理组'],
      ['condition', '两组均在 23 °C'],
      ['constraint', '全程不导出'],
      ['hypothesis', '乙可能更易褪色，尚无实测'],
      ['question', '是否需要控制湿度'],
      ['evidence', '已有一份经过核对的合成观察记录'],
    ]
    const writes = []
    for (let i = 0; i < 500; i++) {
      const [kind, body] = seed[i] ?? ['condition', '合成批次 ' + i + ' 的协议仍待复核']
      const active = { prompts: [body], state: data.state }
      const ctx = context()
      const start = performance.now()
      const result = researchCall(ctx, active, { action: 'write', items: [{ kind, text: body }] })
      writes.push(elapsed(start))
      assert.equal(result.ok, true)
      if ([7, 99, 499].includes(i)) {
        measure(i + 1)
        session = startSession()
        const coldMs = await ask()
        const times = []
        for (let step = 0; step < 4; step++) times.push(await ask())
        const input = requests
          .at(-1)
          .input.filter((x) => x.role === 'user')
          .at(-1).content[0].text
        results.data.push({ n: i + 1, coldMs, warmMs: stats(times), lastUserChars: input.length })
        session.close()
      }
    }
    results.writeMs = stats(writes)
    const x = context()
    results.lastPageBounded = x.layers.more && JSON.stringify(x.layers).length < 4400
    assert.ok(results.lastPageBounded)
  }
  results.snapshots = samples
  results.requests = requests.length
  results.automaticExtraCalls = 0
  if (process.argv[3]) {
    const { getEncoding } = await import(pathToFileURL(realpathSync(process.argv[3])))
    const encoder = getEncoding('o200k_base')
    const count = (x) =>
      encoder.encode(typeof x === 'string' ? x : JSON.stringify(x), [], []).length
    const first = requests[0]
    results.estimate_o200k_json = {
      tools: count(first.tools),
      developer: count(first.input.filter((x) => x.role === 'developer')),
      firstBody: count(first),
      promptAtCheckpoints: [first, ...[13, 18, 23].map((i) => requests[i]).filter(Boolean)].map(
        (b) => count(b.input.filter((x) => x.role === 'user').at(-1).content[0].text),
      ),
    }
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  session?.close()
  server.closeAllConnections()
  server.close()
  if (dirname(realpathSync(home)) === parent) rmSync(home, { recursive: true })
}

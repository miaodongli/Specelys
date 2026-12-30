// Test service only. Loopback provider, production SPS launcher and package.
import { DatabaseSync } from 'node:sqlite'
import { observe, coreProcesses, crashFixtureServer } from './worker-observer.mjs'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import {
  copyFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  mkdtempSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
const [, , cli, catalog, port = '0', seed] = process.argv
const entry = realpathSync(cli)
const binary = dirname(entry)
const version = JSON.parse(readFileSync(join(binary, '../package.json'))).version
const pkg = JSON.parse(readFileSync(join(binary, '../package.json')))
const native = process.platform === 'win32'
const runtime = pkg.private
  ? join(binary, '..')
  : dirname(
      createRequire(entry).resolve(
        'specelys-' + process.platform + '-' + process.arch + '/package.json',
      ),
    )
assert(
  readFileSync(join(runtime, 'bin', native ? 'sps-server.exe' : 'sps-server')).includes(
    'SPS_TEST_RESPONSES_URL',
  ),
)
assert(
  readFileSync(join(binary, '../agent/codex/runtime.mjs'), 'utf8').includes('sps-local-fixture'),
)
const local = process.env.SPS_TEST_TEMP || join(process.cwd(), '.sps-test')
mkdirSync(local, { recursive: true, mode: 0o700 })
const home = mkdtempSync(join(local, 'browser-'))
if (process.platform === 'darwin' && process.env.GITHUB_ACTIONS === 'true') {
  execFileSync('/bin/bash', [fileURLToPath(new URL('native/ci-keychain.sh', import.meta.url))], {
    env: { ...process.env, HOME: home },
    stdio: ['ignore', 'ignore', 'inherit'],
    timeout: 20000,
  })
}
// Optional synthetic library for local upgrade tests. Always copy into the disposable home.
if (seed) {
  mkdirSync(join(home, '.specelys'), { recursive: true, mode: 0o700 })
  copyFileSync(seed, join(home, '.specelys/library.sqlite'))
}
const jobRoot = join(home, 'test-temp')
mkdirSync(jobRoot, { mode: 0o700 })
const project = join(home, 'lab')
mkdirSync(project)
mkdirSync(join(project, 'results'))
writeFileSync(join(project, 'source.txt'), 'SPS FILE ' + randomUUID())
const event = (obj) => console.log(JSON.stringify(obj))
const queue = []
let yesterday = false,
  crashed = false
let reviewDecision = 'allow'
let observation,
  count = 0,
  waiting,
  app,
  stopping = false,
  offline = false,
  generatedTree
const fixture = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, 'Bearer sps-local-fixture')
    if (req.method === 'GET') {
      const ids =
        req.url === '/models'
          ? ['deepseek-flash', 'deepseek-pro']
          : req.url === '/v1/models'
            ? ['gpt-5.4-mini', 'gpt-5.4']
            : ['lab/test']
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: ids.map((id) => ({ id })) }))
      return
    }
    assert(req.url.endsWith('/responses'))
    let raw = ''
    for await (const bytes of req) raw += bytes
    if (offline) return res.destroy()
    const body = JSON.parse(raw)
    if (body.stream === false && typeof body.input === 'string') {
      const summary = JSON.parse(body.input)
      assert(body.store === false && !body.tools && summary.operation && summary.request)
      assert(!/NEVER_VISIBLE|HIDDEN_FILE|file:\/\/|Bearer |sps-local-fixture|\/home\//.test(raw))
      event({ type: 'review', kind: summary.operation.kind })
      return res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          output: [{ type: 'message', content: [{ type: 'output_text', text: reviewDecision }] }],
        }),
      )
    }
    const step = queue.shift()
    assert(step, 'Unexpected model call')
    const n = ++count,
      id = 'resp_' + n
    const last = body.input.filter((e) => e.type === 'function_call_output').at(-1)
    event({
      type: 'model',
      n,
      model: body.model,
      effort: body.reasoning?.effort,
      tools: body.tools.map((t) => t.name),
      input: body.input.filter((x) => x.role === 'user').map((x) => x.content),
      receipt: last?.output,
      tool: step.name || 'answer',
    })
    writeFileSync(join(home, 'request-' + n + '.json'), JSON.stringify(body))
    if (step.httpError) {
      res.writeHead(step.httpError, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          error: { type: 'invalid_request_error', message: 'PROVIDER_BODY_MUST_STAY_LOCAL' },
        }),
      )
      return
    }
    // Resolve opaque capabilities from the renderer-visible test exchange.
    if (step.args?.source === '@source')
      step.args.source = JSON.stringify(body.input.filter((i) => i.role === 'user').at(-1)).match(
        /src_[a-f0-9]{20}/,
      )?.[0]
    if (step.args?.candidate === '@candidate') {
      const prior = JSON.parse(last.output)
      step.args.candidate = prior.candidate ?? prior.items?.[0]?.candidate
    }
    if (step.args?.params?.base === '@version')
      step.args.params.base = JSON.parse(last.output).version
    if (step.args?.params?.resultId === '@last')
      step.args.params.resultId = JSON.parse(last.output).resultId
    if (step.hold) {
      event({ type: 'hold', n })
      await Promise.race([
        new Promise((resolve) => {
          waiting = resolve
        }),
        delay(30000, null, { ref: false }),
      ])
    }
    const item = step.name
      ? {
          type: 'function_call',
          id: 'fc_' + n,
          name: step.name,
          call_id: 'call_' + n,
          arguments: JSON.stringify(step.args),
        }
      : {
          type: 'message',
          role: 'assistant',
          id: 'msg_' + n,
          status: 'completed',
          content: [{ type: 'output_text', text: step.text }],
        }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const value of [
      { type: 'response.created', response: { id, status: 'in_progress' } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      {
        type: 'response.completed',
        response: { id, status: 'completed', output: [item], usage: step.usage },
      },
    ])
      res.write('data: ' + JSON.stringify(value) + '\n\n')
    res.end()
  } catch (e) {
    event({ type: 'failure', error: String(e) })
    res.writeHead(400).end()
  }
})
fixture.listen(0, '127.0.0.1')
await once(fixture, 'listening')
const input = createInterface({ input: process.stdin })
function stop() {
  stopping = true
  app?.kill('SIGTERM')
}
input.on('line', (line) => {
  const message = JSON.parse(line)
  if (message.observe) {
    observation = observe(app.pid, home)
    event({ type: 'observing' })
  }
  if (message.workers) event({ type: 'workers', ...observation() })
  if (message.preparation) {
    // Use the real projector and a private fixture. No sleep or delay hook in SPS.
    const tree = join(project, 'many-files')
    if (message.preparation === 'slow') {
      mkdirSync(tree)
      generatedTree = tree
      for (let i = 0; i < 160; i++) {
        const dir = join(tree, String(i))
        mkdirSync(dir, { recursive: true })
        for (let j = 0; j < 100; j++) writeFileSync(join(dir, j + '.py'), '# generated helper\n')
      }
    } else if (message.preparation === 'exclude') {
      renameSync(tree, join(project, 'node_modules'))
      generatedTree = join(project, 'node_modules')
      const dir = join(project, 'local')
      mkdirSync(dir)
      writeFileSync(join(dir, 'pyvenv.cfg'), 'home = test')
      writeFileSync(join(dir, 'helper.py'), 'DEPENDENCY_NEVER_VISIBLE')
      writeFileSync(join(project, 'raw.vms'), 'SCIENCE_NEVER_VISIBLE')
      writeFileSync(join(project, 'ordinary.md'), '1.2,3.4\n5.6,7.8\nSCIENCE_NEVER_VISIBLE')
      writeFileSync(join(project, 'escaped.md'), '1.2,3.4\\n5.6,7.8\\nSCIENCE_NEVER_VISIBLE')
    }
    event({ type: 'prepared' })
  }
  if (message.offline) {
    offline = true
    event({ type: 'offline' })
  }
  if (message.review) {
    reviewDecision = message.review
    event({ type: 'reviewSet' })
  }
  if (message.queue) {
    queue.push(...message.queue)
    event({ type: 'queued' })
  }
  if (message.cores) event({ type: 'cores', ids: coreProcesses(app.pid) })
  if (message.restart) {
    yesterday = !!message.yesterday
    if (message.crashServer) {
      assert.equal(port, '0')
      assert.equal(dirname(home), local)
      assert.equal(realpathSync(home), home)
      crashFixtureServer(app.pid, home, 'http://127.0.0.1:' + fixture.address().port)
      crashed = true
    } else app?.kill('SIGTERM')
  }
  if (message.stop) stop()
  if (message.release) waiting?.()
})
input.once('close', stop)
setTimeout(stop, process.argv.includes('--long-idle') ? 900000 : 600000).unref()
do {
  app = spawn(process.execPath, [entry, 'web', '--no-open'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: native
        ? [dirname(process.execPath), join(process.env.SystemRoot, 'System32')].join(';')
        : dirname(process.execPath) + ':/usr/bin:/bin',
      ...(native
        ? {
            USERPROFILE: home,
            SystemRoot: process.env.SystemRoot,
            WINDIR: process.env.SystemRoot,
            APPDATA: process.env.APPDATA,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
          }
        : {}),
      ...(!native ? { TMPDIR: jobRoot } : {}),
      HOME: home,
      LANG: 'C.UTF-8',
      ...(port === 'default' ? {} : { SPS_PORT: port }),
      ...(catalog ? { SPS_PLUGIN_CATALOG: catalog } : {}),
      SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:' + fixture.address().port,
    },
  })
  const ended = once(app, 'exit')
  for await (const line of createInterface({ input: app.stdout })) {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
    if (url) {
      assert(!line.includes('复用'))
      event({ type: 'ready', url, project, home, pid: app.pid, version })
    }
  }
  const [exit] = await ended
  if (crashed) {
    assert.equal(exit, 1)
    crashed = false
    event({ type: 'crashed' })
  } else if (exit && !stopping) {
    event({ type: 'failure', error: 'SPS exited ' + exit })
    break
  }
  if (!stopping) {
    if (yesterday) {
      assert.equal(dirname(home), local)
      assert.equal(realpathSync(home), home)
      const db = new DatabaseSync(join(home, '.specelys/library.sqlite'))
      try {
        db.exec(
          'BEGIN IMMEDIATE; UPDATE window_runs SET started=started-86400000,updated=updated-86400000; UPDATE chats SET updated=updated-86400000; COMMIT',
        )
      } finally {
        db.close()
      }
      yesterday = false
    }
    event({ type: 'closed' })
    await delay(180)
  }
} while (!stopping)
// Only the synthetic dependency tree belongs to this pressure test.
if (generatedTree) {
  assert.equal(realpathSync(generatedTree), generatedTree)
  assert.equal(dirname(generatedTree), project)
  assert.equal(dirname(project), home)
  assert.equal(dirname(home), local)
  rmSync(generatedTree, { recursive: true })
}
fixture.close()
fixture.closeAllConnections()
input.close()
process.stdin.destroy()

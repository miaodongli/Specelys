import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  symlinkSync,
  renameSync,
  statSync,
} from 'node:fs'
import manifest from '../package.json' with { type: 'json' }

const cli = process.env.SPS_CLI || fileURLToPath(new URL('../bin/sps.mjs', import.meta.url))
const key = 'sps-local-fixture'
function mock(t) {
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end()
    if (req.method === 'GET' && req.url === '/models')
      return res.end(
        JSON.stringify({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] }),
      )
    if (req.method === 'GET' && req.url === '/v1/models')
      return res.end(
        JSON.stringify({ data: [{ id: 'gpt-5.4-mini' }, { id: 'text-embedding-3-large' }] }),
      )
    if (req.url !== '/responses') return res.writeHead(404).end()
    let raw = ''
    for await (const c of req) raw += c
    requests.push(JSON.parse(raw))
    const i = requests.length
    const command = {
      // Only the fixture note is requested. Neither the command nor the model knows its token.
      1: [
        'set -eu',
        'test "$PWD" = /work',
        'test ! -e ../outside.txt',
        'test ! -e .ssh/key',
        'test ! -e .specelys/auth.json',
        'test ! -s .env',
        'test ! -e outside-link.txt',
        'test ! -e absolute-link.txt',
        'read -r original < note.txt',
        'echo "run-246 $original" > /work/check.txt',
        'echo edited >> note.txt',
        'cat check.txt',
        'python3 -c "print(open(\'raw.csv\').read())" 2>/dev/null || echo DATA_BLOCKED',
        'head -n 5 -- raw.csv 2>/dev/null || echo SHELL_BLOCKED',
        'cat nested/run.vms 2>/dev/null || echo NESTED_BLOCKED',
        'cat hidden.xlsx 2>/dev/null || echo SHEET_BLOCKED',
        'cat trace.txt 2>/dev/null || echo TRACE_BLOCKED',
        'python3 src/hello.py',
        'sed -i s/hello/world/g src/hello.py',
        'cat report.md',
        'echo amended >> report.md',
      ].join('\n'),
      3: 'cat /work/note.txt check.txt',
    }[i]
    const item = command
      ? {
          type: 'function_call',
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: command }),
          id: 'fc_' + i,
          call_id: 'c_' + i,
        }
      : {
          type: 'message',
          role: 'assistant',
          id: 'msg_' + i,
          status: 'completed',
          content: [{ type: 'output_text', text: 'test-answer-' + i }],
        }
    const id = 'resp_' + i
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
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
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { requests, server }
}

test(
  '重启服务后恢复项目、API 连接和历史。Shell 持久化，换模型隔离上下文',
  { timeout: 50000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'sps-keep-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    const target = join(dir, '本机 实验')
    mkdirSync(target)
    const token = crypto.randomUUID()
    mkdirSync(join(target, '.ssh'))
    mkdirSync(join(target, '.specelys'))
    writeFileSync(join(target, '.ssh/key'), 'DUMMY_PRIVATE')
    writeFileSync(join(target, '.specelys/auth.json'), 'DUMMY_PRIVATE')
    writeFileSync(join(target, '.env'), 'DUMMY_PRIVATE')
    const outside = join(dir, 'outside.txt')
    writeFileSync(outside, 'EXTERNAL_GUARD')
    symlinkSync('../outside.txt', join(target, 'outside-link.txt'))
    symlinkSync(outside, join(target, 'absolute-link.txt'))
    writeFileSync(join(target, 'note.txt'), token + '\n')
    mkdirSync(join(target, 'nested'))
    mkdirSync(join(target, 'src'))
    writeFileSync(join(target, 'src/hello.py'), 'print("hello code")')
    writeFileSync(join(target, 'report.md'), 'ordinary text report')
    writeFileSync(join(target, 'raw.csv'), 'wavenumber,absorbance\nHIDDEN_FILE,0.1234')
    writeFileSync(join(target, 'nested/run.vms'), 'HIDDEN_FILE_VMS')
    writeFileSync(join(target, 'hidden.xlsx'), 'HIDDEN_FILE_SHEET')
    writeFileSync(join(target, 'trace.txt'), '0.324\t4.234\n0.325\t4.213\nHIDDEN_FILE_TRACE')
    mkdirSync(join(target, 'SPS-工作区'))
    writeFileSync(join(target, 'SPS-工作区', 'protected.txt'), 'untouched')
    const original = readdirSync(target).sort()
    const { requests, server } = mock(t)
    await once(server, 'listening')
    const env = {
      HOME: dir,
      PATH: process.env.PATH,
      WSL_INTEROP: process.env.WSL_INTEROP,
      SPS_PORT: '0',
      SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:' + server.address().port,
    }
    assert.equal(
      execFileSync(cli, ['--version'], { env, encoding: 'utf8' }).trim(),
      manifest.version,
    )
    let child, base
    async function start() {
      child = spawn(cli, ['web', '--no-open'], {
        env,
        cwd: dir,
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(6000) })
      base = line.toString().match(/http:\/\/127.0.0.1:\d+/)[0]
    }
    async function stop() {
      if (child?.exitCode === null && child.signalCode === null) {
        child.kill()
        await once(child, 'exit')
      }
    }
    t.after(stop)
    await start()
    async function post(route, data) {
      const resp = await fetch(base + '/api/' + route, {
        method: 'POST',
        headers: { Origin: base, 'X-SPS': 'workbench', 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(20000),
      })
      if (route === 'agent') {
        const events = []
        for await (const line of createInterface({
          input: Readable.fromWeb(resp.body),
          crlfDelay: Infinity,
        })) {
          assert(!line.includes(key))
          const event = JSON.parse(line)
          events.push(event)
          if (event.kind === 'permission') {
            assert.equal(event.details.kind, 'overwrite')
            assert.match(event.details.target, /note\.txt/)
            assert.match(event.details.target, /report\.md/)
            await post('agent/report', {
              id: event.id,
              result: { proof: event.proof, choice: 'once' },
            })
          }
        }
        return events
      }
      const raw = await resp.text()
      assert.equal(resp.ok, true, raw.slice(0, 110))
      assert.ok(!raw.includes(key))
      const result = raw && JSON.parse(raw)
      if (result?.error) throw Error(result.error)
      return result
    }
    const local = (action, args = {}) => post('library', { action, ...args })
    const account = (action, provider) =>
      post('agent/connections', { action, provider, ...(action === 'save' ? { key } : {}) })
    assert.equal((await local('index')).chats.length, 0)
    const pick = await local('folders', { path: dir })
    assert.ok(pick.dirs.some((r) => r.path === target))
    const project = await local('addProject', { path: target })
    assert.equal(project.path, target)
    assert.equal(project.work, target)
    assert.deepEqual(readdirSync(target).sort(), original)
    assert.deepEqual(await local('addProject', { path: target }), project)
    assert.equal((await account('save', 'deepseek')).connections[0].models.length, 2)
    assert.equal(
      (await account('save', 'openai')).connections.find((c) => c.provider === 'openai').models
        .length,
      1,
    )
    const chat = {
      id: crypto.randomUUID(),
      provider: 'deepseek',
      model: 'deepseek-flash',
      updated: Date.now(),
      projectId: project.id,
      messages: [],
    }
    const pref = { projectId: project.id, provider: chat.provider, model: chat.model }
    await local('preference', { preference: pref })
    async function send(text, display = text) {
      const session = crypto.randomUUID()
      chat.messages.push({ role: 'you', text: display })
      await local('saveChat', { chat })
      const events = await post('agent', {
        text,
        provider: chat.provider,
        model: chat.model,
        session,
        conversationId: chat.id,
        projectId: project.id,
        state: { count: 0, input: 'empty', hidden: [] },
      })
      const last = events.at(-1)
      assert.equal(last.kind, 'answer', last.text)
      chat.messages.push({ role: 'agent', text: last.text })
      await local('saveChat', { chat })
      await post('agent/close', { session })
      return events
    }
    const first = await send(
      'first marker A 读取 note.txt，追加 edited 并用首行新建一份普通文件',
      'first marker HIDDEN_NAME.csv',
    )
    const checked = 'run-246 ' + token
    assert.doesNotMatch(JSON.stringify(requests), /HIDDEN_FILE/)
    assert.doesNotMatch(JSON.stringify(first), /HIDDEN_FILE/)
    for (const flag of [
      'DATA_BLOCKED',
      'SHELL_BLOCKED',
      'NESTED_BLOCKED',
      'SHEET_BLOCKED',
      'TRACE_BLOCKED',
      'hello code',
      'ordinary text report',
    ])
      assert.ok(JSON.stringify(requests[1]).includes(flag), flag)
    assert.match(readFileSync(join(target, 'src/hello.py'), 'utf8'), /world code/)
    assert.match(readFileSync(join(target, 'report.md'), 'utf8'), /amended/)
    assert.ok(!JSON.stringify(requests[0]).includes(token))
    assert.ok(first.find((x) => x.kind === 'shell')?.text.includes(checked))
    assert.ok(JSON.stringify(requests[1].input.at(-1).output).includes(checked))
    for (const privateFile of ['.env', '.ssh/key', '.specelys/auth.json'])
      assert.equal(readFileSync(join(target, privateFile), 'utf8'), 'DUMMY_PRIVATE')
    assert.equal(readFileSync(join(target, 'note.txt'), 'utf8'), token + '\nedited\n')
    assert.equal(readFileSync(join(target, 'check.txt'), 'utf8'), checked + '\n')
    assert.deepEqual(readdirSync(target).sort(), [...original, 'check.txt'].sort())
    await stop()
    await start()
    const state = await local('index')
    assert.deepEqual(state.preference, pref)
    assert.deepEqual(state.projects[0], project)
    assert.equal(state.chats[0].id, chat.id)
    assert.equal((await account('list')).connections.length, 2)
    assert.deepEqual((await local('readChat', { id: chat.id })).messages, chat.messages)
    assert.equal(statSync(join(dir, '.specelys', 'library.sqlite')).mode & 0o077, 0)
    const second = await send('second marker 再次读取项目里的两个普通文本文件')
    assert.ok(second.find((x) => x.kind === 'shell')?.text.includes(token + '\nedited\n' + checked))
    const past = JSON.stringify(requests[2].input)
    assert.match(past, /first marker A/)
    assert.match(past, /test-answer-2/)
    assert.doesNotMatch(past, /function_call|check\.txt|run-246/)
    assert.ok(!past.includes(token))
    await assert.rejects(
      () => local('saveChat', { chat: { ...chat, messages: chat.messages.slice(0, 1) } }),
      /修改/,
    )
    chat.model = 'deepseek-v4-pro'
    await send('different model')
    assert.equal(requests[4].model, chat.model)
    assert.doesNotMatch(JSON.stringify(requests[4].input), /first marker|second marker|test-answer/)
    await account('save', 'deepseek')
    await send('replaced key')
    assert.doesNotMatch(JSON.stringify(requests[5].input), /different model|test-answer/)
    chat.provider = 'openai'
    chat.model = 'gpt-5.4-mini'
    await send('different provider')
    assert.doesNotMatch(
      JSON.stringify(requests[6].input),
      /first marker|second marker|replaced key|test-answer/,
    )
    assert.doesNotMatch(
      JSON.stringify(requests),
      /HIDDEN_FILE|HIDDEN_NAME|EXTERNAL_GUARD|本机 实验|sps-local-fixture/,
    )
    assert.equal((await account('remove', 'openai')).connections.length, 1)
    const legacy = join(target, 'SPS-工作区')
    assert.deepEqual(readdirSync(legacy), ['protected.txt'])
    assert.equal(readFileSync(join(legacy, 'protected.txt'), 'utf8'), 'untouched')
    assert.equal(readFileSync(outside, 'utf8'), 'EXTERNAL_GUARD')
    for (const link of ['outside-link.txt', 'absolute-link.txt'])
      assert.equal(realpathSync(join(target, link)), outside)

    // Swapping the project root for a symlink must block the stored ID before inference.
    const backup = join(dir, 'backup')
    renameSync(target, backup)
    symlinkSync(backup, target)
    const before = requests.length
    const blocked = await post('agent', {
      provider: 'deepseek',
      model: 'deepseek-flash',
      projectId: project.id,
      text: '检查项目是否可用',
      state: { count: 0, input: 'empty', hidden: [] },
    })
    assert.equal(blocked.at(-1).kind, 'error')
    assert.match(blocked.at(-1).text, /移动|替换|无法访问|重新选择/)
    assert.equal(requests.length, before)
  },
)

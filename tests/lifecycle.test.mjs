import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstatSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const cli = process.env.SPS_CLI || 'sps'
const env = { ...process.env, SPS_NO_OPEN: '1', SPS_PORT: '0' }
const run = async (command, port) =>
  (await promisify(execFile)(cli, [command, '--port', String(port)], { env, timeout: 4000 })).stdout

async function temporary(t, useFlag = false) {
  const child = spawn(cli, useFlag ? ['web', '--port', '0'] : ['web'], {
    env: useFlag ? { ...env, SPS_PORT: 'invalid-flag-takes-priority' } : env,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT')
    await closed
  })
  const [first] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) })
  const base = first.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(base)
  return { base, port: new URL(base).port, closed, child }
}

async function tab(t, base) {
  const controller = new AbortController()
  const close = () => controller.abort()
  t.after(close)
  const response = await fetch(base + '/api/lifecycle', {
    headers: { 'X-SPS': 'workbench' },
    signal: controller.signal,
  })
  assert.equal(response.status, 200)
  const first = await response.body.getReader().read()
  assert.equal(first.done, false)
  return close
}

test('同一端口复用同用户同版本，其他版本不能停止，状态和手动停止生效', { timeout: 15000 }, async (t) => {
  const { base, port, closed } = await temporary(t, true)
  const reuse = await run('web', port)
  assert.ok(reuse.includes(base + '/'))
  assert.match(reuse, /复用/)
  const other = createConnection('/tmp/specelys-' + process.getuid() + '/web-' + port + '.sock')
  other.write('stop 0.0.0-test\n')
  let raw = ''
  for await (const buf of other) raw += buf
  assert.equal(JSON.parse(raw).result, 'mismatch')
  assert.match(await run('status', port), /运行中/)
  assert.match(await run('stop', port), /已停止/)
  assert.equal((await closed)[0], 0)
  assert.match(await run('status', port), /未运行/)
})

test('其他程序占用端口时不发送控制命令、不换端口、不终止对方', { timeout: 15000 }, async (t) => {
  let received = 0
  const service = createServer((socket) => socket.on('data', (buf) => { received += buf.length }))
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => service.close())
  const { port } = service.address()
  for (const command of ['web', 'status', 'stop']) {
    await assert.rejects(run(command, port), /已被其他服务占用/)
  }
  assert.equal(service.listening, true)
  assert.equal(received, 0)
})

test('刷新和隐藏标签保留实例，最后一页关闭后自动退出', { timeout: 35000 }, async (t) => {
  const { base, port, closed } = await temporary(t)
  const denied = await fetch(base + '/api/lifecycle')
  assert.equal(denied.status, 403)
  await denied.body.cancel()
  const original = await tab(t, base)
  original()
  await delay(600)
  const refreshed = await tab(t, base)
  const other = await tab(t, base)
  assert.match(await run('status', port), /2 个标签页/)
  refreshed()
  // No browser JS heartbeat during the full grace period.
  await delay(4700)
  assert.match(await run('status', port), /1 个标签页/)
  const started = performance.now()
  other()
  assert.equal((await closed)[0], 0)
  const ms = performance.now() - started
  assert.ok(ms >= 2700 && ms < 7000, 'last close took ' + ms + 'ms')
  assert.match(await run('status', port), /未运行/)
})

test('网页显示、隐藏和恢复缓存不重复注册，离开会断开长连接', async (t) => {
  const page = new EventTarget()
  globalThis.window = page
  t.after(() => { delete globalThis.window })
  const signals = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/lifecycle')
    assert.equal(options.headers['X-SPS'], 'workbench')
    signals.push(options.signal)
    return new Promise((_, reject) =>
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }),
    )
  })
  await import('../web/src/lifecycle.ts')
  page.dispatchEvent(new Event('pageshow'))
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(signals.length, 1)
  assert.equal(signals[0].aborted, false)
  page.dispatchEvent(new Event('pagehide'))
  assert.equal(signals[0].aborted, true)
  page.dispatchEvent(new Event('pageshow'))
  assert.equal(signals.length, 2)
  assert.equal(signals[1].aborted, false)
  page.dispatchEvent(new Event('pagehide'))
  assert.equal(signals[1].aborted, true)
})

test('强杀启动器后即使未打开页面或页面仍在，空闲后端都能释放', { timeout: 15000 }, async (t) => {
  for (const connected of [false, true]) {
    const { base, port, closed, child } = await temporary(t)
    if (connected) await tab(t, base)
    const path = '/tmp/specelys-' + process.getuid() + '/web-' + port + '.sock'
    const socket = () => lstatSync(path, { throwIfNoEntry: false })?.ino
    const original = socket()
    assert.ok(original)
    t.after(async () => {
      if (socket() === original) await run('stop', port)
    })
    assert.equal(child.kill('SIGKILL'), true)
    assert.equal((await closed)[1], 'SIGKILL')
    for (let i = 0; i < 50 && socket() === original; i++) await delay(60)
    assert.equal(socket(), undefined)
    assert.match(await run('status', port), /未运行/)
  }
})

// Windows Chrome and a real installed WSL command. Default port, or an idle SPS_CHECK_PORT alongside the daily service.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'

const { chromium } = createRequire(import.meta.url)(process.env.SPS_PLAYWRIGHT || 'playwright')
const cli = process.env.SPS_CLI || 'sps'
const port = Number(process.env.SPS_CHECK_PORT || 6060)
assert(Number.isInteger(port) && port > 1023 && port < 65536)
const choose = port === 6060 ? 'unset SPS_PORT; ' : 'export SPS_PORT=' + port + '; '
const args = ['--distribution', 'Ubuntu', '--cd', '~', '--exec', 'bash', '-lc']
const call = (cmd, ...extra) =>
  execFileSync('wsl.exe', [...args, choose + cmd, 'fixture', cli, ...extra], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 6500,
  }).trim()
const status = () => call('"$1" status')
const base = 'http://127.0.0.1:' + port + '/'
async function tabs(n) {
  for (let i = 0; i < 20; i++) {
    if (status().includes(n + ' 个标签页')) return
    await wait(100)
  }
  throw Error('未观察到 ' + n + ' 个标签页')
}
for (const scenario of ['last-tab', 'browser']) {
  assert.match(status(), /未运行/)
  const proc = spawn(
    'wsl.exe',
    [
      ...args,
      choose +
        'set -eu; export HOME="$(mktemp -d -t sps-tab-XXXXXX)"; export SPS_NO_OPEN=1; echo "LAUNCHER $$"; exec "$1" web',
      'fixture',
      cli,
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const closed = once(proc, 'exit')
  let browser,
    launcher,
    own = false
  try {
    for await (const line of createInterface({ input: proc.stdout })) {
      if (line.startsWith('LAUNCHER ')) launcher = line.split(' ')[1]
      if (line.includes('复用')) throw Error('端口已被其他实例占用')
      if (line.includes('仅本机可用')) {
        own = true
        break
      }
    }
    assert.ok(own && /^\d+$/.test(launcher))
    assert.ok(status().includes(base))
    const server = call('pgrep -P "$2" -x sps-server', launcher)
    assert.match(server, /^\d+$/)
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--disable-background-networking'],
    })
    const ctx = await browser.newContext({ locale: 'zh-CN' })
    const open = async () => {
      const p = await ctx.newPage()
      await p.goto(base)
      await p.getByRole('button', { name: '帮助', exact: true }).waitFor()
      return p
    }
    const a = await open()
    await tabs(1)
    if (scenario === 'last-tab') {
      await a.reload()
      await a.getByRole('button', { name: '帮助', exact: true }).waitFor()
      const b = await open()
      await tabs(2)
      await b.close()
      await wait(4200)
      assert.match(status(), /1 个标签页/)
      assert.match(call('"$1" web --no-open'), /复用/)
    }
    const then = performance.now()
    if (scenario === 'last-tab') await a.close()
    else await browser.close()
    const exit = await Promise.race([closed, wait(10000, null, { ref: false })])
    const ms = Math.round(performance.now() - then)
    assert.equal(exit?.[0], 0)
    assert.ok(ms >= 2700 && ms < 8000)
    assert.match(status(), /未运行/)
    const paths = call(
      'test ! -d /proc/"$2" && test ! -d /proc/"$3" && test ! -S /tmp/specelys-$(id -u)/web-' +
        port +
        '.sock && echo clean',
      launcher,
      server,
    )
    assert.equal(paths, 'clean')
    console.log(
      JSON.stringify({
        scenario,
        ms,
        launcherGone: true,
        serverGone: true,
        controlSocketGone: true,
        port,
      }),
    )
    own = false
  } finally {
    await browser?.close()
    if (own && proc.exitCode === null && call('pgrep -P "$2" -x sps-server || true', launcher))
      call('"$1" stop')
  }
}
console.log('PASS Windows Chrome close and shell cleanup')

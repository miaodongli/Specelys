// Run under Windows Node, with a supported WSL checkout and an idle default port or SPS_CHECK_PORT.
// The first request after the launcher prints its URL must reach the workbench.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { get } from 'node:http'
import { once } from 'node:events'

const port = Number(process.env.SPS_CHECK_PORT || 6060)
assert(Number.isInteger(port) && port > 1023 && port < 65536)
const choose = port === 6060 ? 'unset SPS_PORT; ' : 'export SPS_PORT=' + port + '; '
const args = ['--distribution', 'Ubuntu', '--cd', '~', '--exec', 'bash', '-lc']
const run = (cmd) =>
  execFileSync('wsl.exe', [...args, choose + cmd, 'test', process.env.SPS_CLI || 'sps'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
const url = 'http://127.0.0.1:' + port + '/'
function request() {
  return new Promise((done) => {
    const req = get(url, { agent: false }, (res) => {
      res.resume()
      res.once('end', () => done(res.statusCode))
    })
    req.once('error', (e) => done(e.code))
    req.setTimeout(300, () => req.destroy())
  })
}
const results = []
for (let i = 0; i < 6; i++) {
  assert.match(run('"$1" status'), /未运行/)
  const child = spawn(
    'wsl.exe',
    [
      ...args,
      choose +
        'set -eu; root=$(mktemp -d); export HOME="$root"; trap \'rmdir "$root" 2>/dev/null || true\' EXIT; "$1" web --no-open',
      'test',
      process.env.SPS_CLI || 'sps',
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const exit = once(child, 'exit')
  let own = false
  const then = performance.now()
  try {
    let start, initial
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.includes(url)) {
        start = performance.now()
        initial = request()
      }
      if (line.includes('已复用')) throw Error('端口已占用')
      if (line.includes('仅本机可用')) {
        own = true
        break
      }
    }
    assert(own && initial)
    const first = await initial
    let last = first
    while (last !== 200 && performance.now() - start < 5000) {
      await wait(40)
      last = await request()
    }
    const row = {
      run: i + 1,
      launchMs: Math.round(start - then),
      first,
      readyMs: Math.round(performance.now() - start),
    }
    console.log(JSON.stringify(row))
    results.push(row)
    assert.equal(last, 200)
  } finally {
    if (own) assert.match(run('"$1" stop'), /停止/)
    assert.equal((await exit)[0], 0)
  }
}
assert(results.every((r) => r.first === 200))

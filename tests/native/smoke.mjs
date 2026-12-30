import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { resolve, join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
const home = mkdtempSync(join(realpathSync(tmpdir()), 'sps-smoke-'))
process.env.HOME = home
process.env.USERPROFILE = home
import assert from 'node:assert/strict'
const cli = resolve(process.argv[2])
const driver = (...args) =>
  execFileSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    timeout: 35000,
    windowsHide: true,
  })
console.log('CLI', driver('--version').trim(), driver('doctor').trim())
const child = spawn(process.execPath, [cli, 'web', '--no-open', '--port', '0'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  windowsHide: true,
})
const closed = once(child, 'close')
let success = false
const timeout = setTimeout(() => child.kill(), 20000)
try {
  for await (const line of createInterface({ input: child.stdout })) {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
    if (!url) continue
    const port = new URL(url).port
    console.log('started', port)
    const headers = {
      'x-sps': 'workbench',
      origin: url.slice(0, -1),
      'content-type': 'application/json',
    }
    const html = await fetch(url)
    assert.equal(html.status, 200)
    const status = driver('status', '--port', port)
    assert.match(status, /运行中/)
    console.log(status.trim())
    const index = await fetch(url + 'api/library', {
      method: 'POST',
      headers,
      body: '{"action":"index"}',
    })
    const result = await index.json()
    if (!index.ok) console.log('index', index.status, result.error)
    assert.equal(index.status, 200)
    console.log('library', Object.keys(result))
    console.log(driver('stop', '--port', port).trim())
    success = true
  }
  assert.equal((await closed)[0], 0)
  assert.equal(success, true)
} finally {
  clearTimeout(timeout)
  if (child.exitCode === null) child.kill()
  await closed
  if (success) rmSync(home, { recursive: true, force: true })
}

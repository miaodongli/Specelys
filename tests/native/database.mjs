// Force rollback journals to appear/disappear while several other Node
// processes perform the host's pre-open file and permission checks.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const [root, mode] = process.argv.slice(2)
const home = mode
  ? process.env.HOME
  : mkdtempSync(join(realpathSync.native(tmpdir()), 'sps-journal-'))
assert(home && home.includes('sps-journal-'))
process.env.HOME = process.env.USERPROFILE = home
const load = (name) => import(pathToFileURL(join(resolve(root), 'agent', name + '.mjs')))
const {
  locations: { privateDatabase },
} = await load('platform/index')
const { library } = await load('library')
const path = join(home, '.specelys', 'library.sqlite')
const ready = join(home, 'start')
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

if (!mode) {
  library({ action: 'index' })
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE fixture (n INTEGER); INSERT INTO fixture VALUES(0)')
  db.close()
  if (process.platform === 'win32') {
    const original = join(home, 'synthetic.txt')
    writeFileSync(original, 'synthetic')
    for (const suffix of ['-journal', '-wal', '-shm']) {
      linkSync(original, path + suffix)
      assert.throws(() => privateDatabase())
      unlinkSync(path + suffix)
      assert.equal(privateDatabase(), path)
    }
  }
  const workers = ['read', 'read', 'library', 'write'].map((task) => {
    const worker = fork(process.argv[1], [root, task], {
      windowsHide: true,
      timeout: 45000,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    })
    return { worker, result: once(worker, 'exit'), ready: once(worker, 'message') }
  })
  try {
    await Promise.all(workers.map((child) => child.ready))
    writeFileSync(ready, 'go')
    const exits = await Promise.all(workers.map((child) => child.result))
    for (const [status] of exits) assert.equal(status, 0)
    const verified = new DatabaseSync(path, { readOnly: true })
    const written = verified.prepare('SELECT n FROM fixture').get().n
    assert(written > 0)
    assert.equal(verified.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(verified.prepare('PRAGMA foreign_key_check').all(), [])
    verified.close()
    console.log('Concurrent journal verification passed:', written, 'commits')
  } finally {
    for (const { worker } of workers)
      if (worker.exitCode === null && worker.signalCode === null) worker.kill()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
} else {
  process.send('ready')
  const limit = Date.now() + 12000
  while (!existsSync(ready)) {
    assert(Date.now() < limit)
    sleep(10)
  }
  const until = Date.now() + 3000
  let n = 0
  if (mode === 'write') {
    const db = new DatabaseSync(privateDatabase())
    db.exec('PRAGMA busy_timeout=5000')
    const step = db.prepare('UPDATE fixture SET n=n+1')
    while (Date.now() < until) {
      step.run()
      if (++n % 3 === 0) sleep(2)
    }
    db.close()
  } else {
    while (Date.now() < until) {
      if (mode === 'library') assert(Array.isArray(library({ action: 'index' }).projects))
      else assert.equal(privateDatabase(), path)
      n++
    }
  }
  assert(n > 0)
  console.log('Synthetic database', mode, n)
}

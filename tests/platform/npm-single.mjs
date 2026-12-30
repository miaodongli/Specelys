// Exercise the actual npm command names without publishing or reading user
// credentials. Serve just the local npm pack output on an ephemeral port.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  createReadStream,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  mkdirSync,
  symlinkSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../../package.json' with { type: 'json' }

assert.equal(manifest.name, 'specelys')
assert.ok(manifest.private)
const archive = realpathSync(process.argv[2])
const hash = createHash('sha512')
for await (const bytes of createReadStream(archive)) hash.update(bytes)
const integrity = 'sha512-' + hash.digest('base64')
const root = realpathSync(tmpdir())
const dir = mkdtempSync(join(root, 'sps-npm-'))
const bin = join(dir, 'tools')
const prefix = join(dir, 'prefix')
const cli = join(prefix, 'bin', 'sps')
const routes = []
const pkg = '/specelys/-/specelys-' + manifest.version + '.tgz'
const registry = createServer((req, res) => {
  const route = new URL(req.url, origin).pathname
  routes.push([req.method, route])
  if (req.method === 'GET' && route === '/specelys') {
    const source = { ...manifest, dist: { tarball: origin + pkg, integrity } }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        name: 'specelys',
        'dist-tags': { latest: manifest.version },
        versions: { [manifest.version]: source },
      }),
    )
  } else if (req.method === 'GET' && route === pkg) {
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': statSync(archive).size,
    })
    createReadStream(archive).pipe(res)
  } else res.writeHead(404).end()
})
registry.listen(0, '127.0.0.1')
await once(registry, 'listening')
const origin = 'http://127.0.0.1:' + registry.address().port
const env = {
  HOME: dir,
  PATH: bin + ':/usr/bin:/bin',
  LANG: 'C.UTF-8',
  npm_config_registry: origin + '/',
  npm_config_cache: join(dir, 'cache'),
  npm_config_prefix: prefix,
  npm_config_userconfig: '/dev/null',
  npm_config_yes: 'true',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_update_notifier: 'false',
  SPS_PORT: '0',
}
const options = { cwd: dir, env, encoding: 'utf8', timeout: 60000 }
async function program(name, args, web = false) {
  const child = spawn(name, args, {
    ...options,
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true,
  })
  const done = once(child, 'exit')
  let stopped = false
  try {
    const output = createInterface({ input: child.stdout })
    for await (const line of output) {
      const url = web && line.match(/http:\/\/127\.0\.0\.1:(\d+)\//)
      if (!url) continue
      const request = await fetch(url[0], { signal: AbortSignal.timeout(5000) })
      assert.equal(request.status, 200)
      assert.match(await request.text(), /<title>Specelys/)
      const flags = ['--port', url[1]]
      const status = execFileSync(cli, ['status', ...flags], options)
      assert.ok(status.includes('SPS ' + manifest.version + ' '))
      assert.match(status, /0 个任务/)
      console.log(name.split('/').at(-1), args[0], status.trim())
      execFileSync(cli, ['stop', ...flags], options)
      stopped = true
    }
    assert.equal((await done)[0], 0)
    if (web) assert.equal(stopped, true)
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
      await Promise.race([done, delay(3000)])
    }
  }
}
try {
  mkdirSync(bin)
  symlinkSync(realpathSync(process.execPath), join(bin, 'node'))
  for (const name of ['npm', 'npx']) {
    const path = execFileSync('/bin/sh', ['-c', 'command -v ' + name], { encoding: 'utf8' }).trim()
    symlinkSync(realpathSync(path), join(bin, name))
  }
  execFileSync(
    '/bin/sh',
    ['-ec', 'for p in sps cargo rustc codex; do if command -v "$p"; then exit 1; fi; done'],
    options,
  )
  await program('npm', ['install', '-g', 'specelys'])
  assert.equal(execFileSync(cli, ['--version'], options).trim(), manifest.version)
  await program(cli, ['web', '--no-open'], true)
  // Force a separate request for the archive. The installed global bin is
  // outside PATH, and npx gets a fresh prefix and an empty download cache.
  env.npm_config_prefix = join(dir, 'npx-prefix')
  env.npm_config_cache = join(dir, 'npx-cache')
  await program('npx', ['specelys', 'web', '--no-open'], true)
  assert.equal(routes.filter(([, path]) => path === pkg).length, 2)
  assert.ok(
    routes.every(([verb, path]) => verb === 'GET' && (path === pkg || path === '/specelys')),
  )
  console.log('PASS', manifest.version, JSON.stringify(routes))
} finally {
  registry.closeAllConnections()
  registry.close()
  assert.equal(realpathSync(dir), dir)
  assert.equal(dirname(dir), root)
  rmSync(dir, { recursive: true, force: true })
}

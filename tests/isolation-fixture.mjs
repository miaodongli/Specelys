// Private test launcher. Use the production package loader and sandbox.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../', import.meta.url))
const id = 'shapes'
export function makePackage(home, version = '1.0.0', custom = {}) {
  const pkg = mkdtempSync(join(home, 'build-'))
  const operations = ['action', 'read', 'open', 'save', 'export'].map((mode) => ({
    id: mode,
    mode,
    title: '几何操作 ' + mode,
    description: '对选中的图形执行操作。',
    input: {},
    returns: '回执',
  }))
  const manifest = {
    id,
    name: 'Shapes',
    version,
    description: '调整图形',
    author: 'test',
    permissions: ['input', 'output', 'compute'],
    operations,
    protocol: { min: 1, max: 1 },
    gui: 'index.html',
    worker: 'run',
    ...custom.manifest,
  }
  writeFileSync(join(pkg, 'sps.json'), JSON.stringify(manifest))
  const files = ['sps.json']
  if (!custom.noGui) {
    writeFileSync(
      join(pkg, 'index.html'),
      '<!doctype html><title>Shapes</title><button>选择</button><script>document.body.dataset.version=' +
        JSON.stringify(version) +
        '</script>',
    )
    files.push('index.html')
  }
  if (!custom.noWorker) {
    writeFileSync(
      join(pkg, 'run'),
      custom.program || '#!/bin/sh\nprintf \'{"value":1}\' > response.json\n',
      { mode: 0o700 },
    )
    files.push('run')
  }
  if (custom.extra) files.push(...custom.extra(pkg))
  const bytes = execFileSync('tar', ['-C', pkg, '-czf', '-', ...files], { maxBuffer: 1 << 26 })
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const info = {
    id,
    name: manifest.name,
    description: manifest.description,
    version,
    sha256,
    size: bytes.length,
  }
  const dir = join(home, '.specelys', 'market')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const archive = join(dir, id + '-' + version + '.tar.gz')
  const publish = () => {
    writeFileSync(archive, bytes)
    writeFileSync(join(dir, 'catalog.json'), JSON.stringify([info]))
  }
  return { info, publish, archive, bytes }
}
export async function sandbox(
  t,
  { prepare, absent = false, noSandbox = false, direct = false, custom = {} } = {},
) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'sps-test-offline-'))
  const work = join(home, 'temporary')
  const plugin = join(home, '.specelys', 'plugins-v1', id)
  let child, url, headers
  async function halt(signal = 'SIGTERM') {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit', { signal: AbortSignal.timeout(10000) })
      child.kill(signal)
      await closed
    }
  }
  t.after(async () => {
    await halt()
    assert.equal(realpathSync(home), home)
    assert.equal(dirname(home), realpathSync(tmpdir()))
    rmSync(home, { recursive: true })
  })
  mkdirSync(work)
  const first = makePackage(home, '1.0.0', custom)
  first.publish()
  const command = resolve(process.env.SPS_CLI || join(root, 'bin/sps.mjs'))
  const entry = realpathSync(command)
  const bin = dirname(entry)
  const local = createRequire(entry)
  const pkg = local('../package.json')
  const distribution = pkg.optionalDependencies?.['specelys-linux-x64']
    ? dirname(local.resolve('specelys-linux-x64/package.json'))
    : dirname(bin)
  const env = {
    PATH: dirname(process.execPath) + ':/usr/bin:/bin',
    HOME: home,
    TMPDIR: work,
    SPS_PORT: '0',
    SPS_WEB_ROOT: resolve(bin, '../web-dist'),
    SPS_TEST_RESPONSES_URL: 'http://127.0.0.1:1',
  }
  if (direct && !noSandbox) env.SPS_VENDOR = join(distribution, 'vendor')
  if (noSandbox) {
    env.SPS_WEB_ROOT = join(home, 'web-dist')
    mkdirSync(env.SPS_WEB_ROOT)
    writeFileSync(join(env.SPS_WEB_ROOT, 'index.html'), '')
  }
  prepare?.({ home, work, plugin, env })
  const server =
    process.env.SPS_TEST_SERVER ||
    ((direct || noSandbox) && join(distribution, 'bin', 'sps-server'))
  async function start() {
    child = spawn(server ? resolve(server) : command, server ? [] : ['web', '--no-open'], {
      cwd: home,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(12000) })
    url = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0]
    headers = { 'X-SPS': 'workbench', Origin: url, 'Content-Type': 'application/json' }
  }
  await start()
  const post = (path, data) =>
    fetch(url + path, { method: 'POST', headers, body: JSON.stringify(data) })
  const state = async () =>
    (await (await fetch(url + '/api/plugins', { headers })).json()).plugins.find(
      (row) => row.id === id,
    )
  const manage = async (action, prior) => {
    const rec = prior || (await state())
    return post('/api/plugins', { id, action, sha256: rec?.sha256, generation: rec?.generation })
  }
  const offline = (bytes) =>
    fetch(url + '/api/plugins/import', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/gzip' },
      body: bytes,
    })
  const run = async ({ signal, fields, files = [], generation, route = 'run' } = {}) => {
    const request = {
      id,
      generation: generation || (await state())?.generation || 'none',
      operation: 'action',
      instance: randomUUID(),
      document: randomUUID(),
      job: randomUUID(),
      params: {},
      files: files.map((f) => f.name),
      ...fields,
    }
    const form = new FormData()
    form.append('request', JSON.stringify(request))
    for (const file of files) form.append('file', file, 'input')
    return fetch(url + '/api/plugins/' + route, {
      method: 'POST',
      headers: { Origin: url, 'X-SPS': 'workbench' },
      body: form,
      signal: signal || AbortSignal.timeout(9000),
    })
  }
  if (!absent) {
    const r = await manage('install')
    assert.equal(r.status, 200, await r.text())
    assert((await state()).enabled && existsSync(join(plugin, 'run')))
  }
  return {
    home,
    get child() {
      return child
    },
    get url() {
      return url
    },
    get headers() {
      return headers
    },
    work,
    plugin,
    id,
    first,
    manage,
    state,
    run,
    post,
    offline,
    start,
    halt,
  }
}

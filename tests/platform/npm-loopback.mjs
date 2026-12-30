// Standalone release acceptance. Run with a directory of npm tarballs and
// measured records, or --public next|latest|<version> <expected-version>.
// Only a single-file private developer pack uses the historical smoke suite.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'

const [source = 'dist', tag = process.env.INSTALL, expected = process.env.EXPECTED] =
  process.argv.slice(2)
const online = source === '--public'
if (!online && statSync(source).isFile()) {
  await import('./npm-single.mjs')
} else {
  await run()
}

async function run() {
  const target = process.platform + '-' + process.arch
  const win = process.platform === 'win32'
  const runtime = 'specelys-' + target
  const folder = resolve(source)
  const records = new Map()
  const routes = []
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'sps-install-'))
  const registry = createServer((req, res) => {
    const path = req.url.slice(1)
    routes.push(path)
    const record = records.get(path)
    if (req.method === 'GET' && record) {
      const pkg = record.manifest
      const version = pkg.version
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({
          name: pkg.name,
          'dist-tags': { next: version, latest: version },
          versions: {
            [version]: {
              ...pkg,
              dist: { integrity: record.integrity, tarball: origin + record.filename },
            },
          },
        }),
      )
    }
    const file = [...records.values()].find((r) => r.filename === path)
    if (req.method === 'GET' && file) {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': file.size,
      })
      return createReadStream(join(folder, file.filename)).pipe(res)
    }
    res.writeHead(404).end()
  })
  let origin = 'https://registry.npmjs.org/'
  if (!online) {
    for (const name of ['specelys', runtime]) {
      const record = JSON.parse(readFileSync(join(folder, name + '.json')))
      assert.equal(record.manifest.name, name)
      assert.equal(record.filename, name + '-' + record.manifest.version + '.tgz')
      const hash = createHash('sha512')
      for await (const data of createReadStream(join(folder, record.filename))) hash.update(data)
      assert.equal('sha512-' + hash.digest('base64'), record.integrity)
      records.set(name, record)
    }
    const main = records.get('specelys')
    assert.equal(main.commit, records.get(runtime).commit)
    // npm resolves packuments of incompatible optional dependencies. Expose
    // their actual manifests but no other-platform binary on an install runner.
    for (const name of Object.keys(main.manifest.optionalDependencies)) {
      if (records.has(name)) continue
      const other = JSON.parse(readFileSync(join(folder, name + '.json')))
      assert.equal(other.commit, main.commit)
      assert.equal(other.manifest.name, name)
      assert.equal(other.manifest.version, main.manifest.version)
      records.set(name, other)
    }
    assert.equal(records.size, 4)
    registry.listen(0, '127.0.0.1')
    await once(registry, 'listening')
    origin = 'http://127.0.0.1:' + registry.address().port + '/'
  }
  const version = online ? expected : records.get('specelys').manifest.version
  assert.match(version, /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/)
  if (online) assert(['next', 'latest', version].includes(tag))
  const requested = !online || tag === 'latest' ? 'specelys' : 'specelys@' + tag
  const prefix = join(dir, 'prefix')
  const node = dirname(process.execPath)
  const bin = win ? prefix : join(prefix, 'bin')
  const moduleRoot = join(prefix, win ? '' : 'lib', 'node_modules', 'specelys')
  const entry = join(moduleRoot, 'bin/sps.mjs')
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    PATH: [
      bin,
      node,
      ...(win
        ? [join(process.env.SystemRoot, 'System32'), process.env.SystemRoot]
        : ['/usr/bin', '/bin']),
    ].join(delimiter),
    npm_config_registry: origin,
    npm_config_cache: join(dir, 'npm-cache'),
    npm_config_prefix: prefix,
    npm_config_userconfig: join(dir, '.npmrc'),
    npm_config_globalconfig: join(dir, 'global-npmrc'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    npm_config_yes: 'true',
    SPS_PORT: '0',
    SPS_NO_OPEN: '1',
    LANG: 'en_US.UTF-8',
  }
  for (const name of [
    'TMPDIR',
    'SystemRoot',
    'WINDIR',
    'LOCALAPPDATA',
    'APPDATA',
    'SystemDrive',
    'ComSpec',
    'TEMP',
    'TMP',
    'PATHEXT',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  if (win) {
    // Chrome resolves profile children via the known-folders API. Splitting
    // USERPROFILE and AppData across unrelated roots breaks its profile checks.
    env.APPDATA = join(dir, 'AppData', 'Roaming')
    env.LOCALAPPDATA = join(dir, 'AppData', 'Local')
    mkdirSync(env.APPDATA, { recursive: true })
    mkdirSync(env.LOCALAPPDATA, { recursive: true })
  }
  const npm = [
    process.env.npm_execpath,
    join(node, 'node_modules/npm/bin/npm-cli.js'),
    join(node, '../lib/node_modules/npm/bin/npm-cli.js'),
    join(node, 'npm'),
  ].find((p) => p && existsSync(p))
  assert(npm, 'Need npm from the Node install')
  const spawnTest = (exe, args, options = {}) =>
    spawn(exe, args, {
      cwd: dir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: online ? 600000 : 180000,
      ...options,
    })
  const sps = (...argv) =>
    win
      ? spawnTest(process.env.ComSpec, ['/d', '/c', 'sps.cmd', ...argv])
      : spawnTest(join(bin, 'sps'), argv)
  async function collect(child, ok = true) {
    const done = once(child, 'close')
    let output = ''
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (v) => {
        output += v
      })
    const [status] = await done
    if ((status === 0) !== ok) throw Error('Unexpected exit ' + status + ' ' + output.slice(-2700))
    return output.trim()
  }
  const npmRun = (...args) => collect(spawnTest(process.execPath, [npm, ...args]))
  const savedProject = join(dir, '演示 项目')
  const document = join(savedProject, 'retained.data')
  const chatId = crypto.randomUUID()
  let projectId, studyId, generation
  async function checkUserData(url) {
    const headers = {
      origin: url.slice(0, -1),
      'X-SPS': 'workbench',
      'content-type': 'application/json',
    }
    const api = async (action, data = {}) => {
      const res = await fetch(url + 'api/library', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action, ...data }),
      })
      assert.equal(res.status, 200, 'library action ' + action)
      return res.json()
    }
    if (!projectId) {
      mkdirSync(savedProject)
      writeFileSync(document, 'LOCAL_ONLY')
      projectId = (await api('addProject', { path: savedProject })).id
      assert(projectId)
      const chat = {
        id: chatId,
        provider: 'deepseek',
        model: 'deepseek-flash',
        updated: Date.now(),
        projectId,
        messages: [{ role: 'you', text: '合成对话' }],
      }
      await api('saveChat', { chat })
      await api('preference', {
        preference: { projectId, provider: chat.provider, model: chat.model },
      })
      studyId = (await api('space', { op: 'createStudy', name: '合成课题' })).id
      assert(studyId)
      if (process.env.SPS_TEST_PLUGINS) {
        const bytes = readFileSync(join(process.env.SPS_TEST_PLUGINS, 'counter-1.0.0.tar.gz'))
        const digest = createHash('sha256').update(bytes).digest('hex')
        const res = await fetch(url + 'api/plugins/import?disabled=true&digest=' + digest, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/gzip' },
          body: bytes,
        })
        assert.equal(res.status, 200, 'fixture install')
        generation = (await res.json()).plugins.find((p) => p.id === 'counter').generation
        assert(generation)
      }
    }
    const data = await api('index')
    assert.equal(data.projects[0].id, projectId)
    assert.equal(data.preference.projectId, projectId)
    assert.equal((await api('readChat', { id: chatId })).messages[0].text, '合成对话')
    assert.equal(readFileSync(document, 'utf8'), 'LOCAL_ONLY')
    if (generation) {
      const res = await fetch(url + 'api/plugins', { headers })
      const plugin = (await res.json()).plugins.find((p) => p.id === 'counter')
      assert.equal(plugin.generation, generation)
      assert.equal(plugin.enabled, false)
    }
  }
  async function launch(running = version) {
    const old = join(dir, 'legacy', win ? '' : 'lib', 'node_modules/specelys/bin/sps.mjs')
    const child =
      running !== version && existsSync(old)
        ? spawnTest(process.execPath, [old, 'web', '--no-open', '--port', '0'])
        : sps('web', '--no-open', '--port', '0')
    const done = once(child, 'close')
    const timeout = setTimeout(() => child.kill(), 65000)
    let launched = false
    child.stderr.pipe(process.stderr, { end: false })
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
        if (!url) continue
        const port = new URL(url).port
        const html = await fetch(url)
        assert.equal(html.status, 200)
        assert.match(await html.text(), /<title>Specelys/)
        const status = await collect(sps('status', '--port', port))
        assert(status.includes('SPS ' + running + ' '), status)
        if (running !== version && existsSync(old)) {
          const conflict = await collect(sps('web', '--no-open', '--port', port), false)
          assert.match(conflict, /版本|不同/)
        }
        await checkUserData(url)
        const response = await fetch(url + 'api/library', {
          method: 'POST',
          headers: {
            origin: url.slice(0, -1),
            'X-SPS': 'workbench',
            'content-type': 'application/json',
          },
          body: '{"action":"index"}',
        })
        assert.equal(response.status, 200)
        assert(Array.isArray((await response.json()).projects))
        await collect(sps('stop', '--port', port))
        launched = true
      }
      assert.equal((await done)[0], 0)
      assert(launched)
    } finally {
      clearTimeout(timeout)
      if (child.exitCode === null) child.kill()
    }
  }
  let passed = false
  try {
    console.log(
      'Testing',
      requested,
      target,
      process.version,
      'expected',
      version,
      online ? 'public' : 'loopback',
    )
    // Stable must upgrade the public RC in the same prefix. Keep a copy of
    // its installed launcher for a live old-server/new-CLI control test.
    const upgrade = version === '0.20.0' && (!online || tag === version)
    let prior
    if (upgrade) {
      await npmRun('install', '-g', 'specelys@next', '--registry=https://registry.npmjs.org/')
      prior = await collect(sps('--version'))
      assert.match(prior, /^0\.20\.0-rc\.\d+$/)
      await launch(prior)
      const legacy = join(dir, 'legacy')
      await npmRun(
        'install',
        '-g',
        'specelys@' + prior,
        '--prefix',
        legacy,
        '--registry=https://registry.npmjs.org/',
      )
    }
    await npmRun('install', '-g', requested)
    const pkg = JSON.parse(readFileSync(join(moduleRoot, 'package.json')))
    assert.equal(pkg.version, version)
    assert.equal(pkg.private, undefined)
    assert.deepEqual(Object.values(pkg.optionalDependencies), [version, version, version])
    const deps = join(moduleRoot, 'node_modules')
    assert.deepEqual(
      readdirSync(deps).filter((n) => n.startsWith('specelys-')),
      [runtime],
    )
    const platform = join(deps, runtime)
    const runtimeMeta = JSON.parse(readFileSync(join(platform, 'package.json')))
    assert.equal(runtimeMeta.version, version)
    if (!online)
      assert.deepEqual(
        routes.filter((s) => s.endsWith('.tgz')).sort(),
        [records.get('specelys').filename, records.get(runtime).filename].sort(),
      )
    for (const rel of [
      'sdk',
      'tests',
      'docs',
      'node_modules/.bin',
      'backend',
      '.sps-test',
      '.npmrc',
      '.env',
    ])
      assert(!existsSync(join(moduleRoot, rel)), rel)
    assert.equal(await collect(sps('--version')), version)
    console.log(await collect(sps('doctor')))
    if (upgrade) {
      await launch(prior)
      console.log('Upgraded', prior, 'to', version, 'with old-server status, conflict and stop')
    }
    const used = readdirSync(prefix, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .reduce((a, e) => a + statSync(join(e.parentPath, e.name)).size, 0)
    console.log(
      'installedBytes',
      used,
      'downloads',
      routes.filter((s) => s.endsWith('.tgz')),
    )
    await launch()
    const tests = dirname(dirname(fileURLToPath(import.meta.url)))
    console.log(
      await collect(spawnTest(process.execPath, [join(tests, 'native/storage.mjs'), moduleRoot])),
    )
    console.log(
      await collect(spawnTest(process.execPath, [join(tests, 'native/database.mjs'), moduleRoot])),
    )
    const marker = join(dir, '.specelys', 'preserve.dat')
    writeFileSync(marker, 'local-only')
    const dbPath = join(dir, '.specelys', 'library.sqlite')
    const verifyData = () => {
      assert.equal(readFileSync(marker, 'utf8'), 'local-only')
      const db = new DatabaseSync(dbPath, { readOnly: true })
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
        assert.equal(db.prepare('PRAGMA user_version').get().user_version, 20)
        assert.equal(db.prepare('SELECT COUNT(*) n FROM studies WHERE id=?').get(studyId).n, 1)
        assert.equal(db.prepare('SELECT COUNT(*) n FROM chats WHERE id=?').get(chatId).n, 1)
      } finally {
        db.close()
      }
    }
    await npmRun('install', '-g', requested)
    verifyData()
    await launch()
    const saved = join(deps, '.hidden-runtime')
    renameSync(platform, saved)
    assert.match(await collect(sps('doctor'), false), /缺少 SPS|运行时/)
    renameSync(saved, platform)
    const metaPath = join(platform, 'package.json')
    const original = readFileSync(metaPath)
    writeFileSync(metaPath, JSON.stringify({ ...runtimeMeta, version: '0.0.0' }))
    assert.match(await collect(sps('doctor'), false), /运行时版本/)
    writeFileSync(metaPath, JSON.stringify({ ...runtimeMeta, cpu: ['wrong'] }))
    assert.match(await collect(sps('doctor'), false), /运行时版本/)
    writeFileSync(metaPath, original)
    const backend = join(platform, 'bin', win ? 'sps-server.exe' : 'sps-server')
    const image = readFileSync(backend)
    const broken = Buffer.from(image)
    broken[broken.length - 1] ^= 1
    writeFileSync(backend, broken)
    assert.match(await collect(sps('doctor'), false), /摘要错误/)
    writeFileSync(backend, image)
    await collect(sps('doctor'))
    if (process.env.SPS_TEST_BROWSER === '1') {
      const testEnv = { ...env, SPS_NATIVE: '1', SPS_CLI: entry, SPS_TEST_TEMP: join(dir, 'homes') }
      for (const key of [
        'ProgramFiles',
        'ProgramFiles(x86)',
        'ProgramW6432',
        'LD_LIBRARY_PATH',
        'SPS_CHROMIUM',
        'GITHUB_ACTIONS',
        'SPS_CI_HOST',
        'SPS_PLAYWRIGHT',
        'SPS_TEST_PLUGINS',
        'SPS_SCREENSHOTS',
        'PLAYWRIGHT_BROWSERS_PATH',
      ]) {
        if (process.env[key]) testEnv[key] = process.env[key]
      }
      for (const name of [
        'browser-acceptance',
        'meter-switch-browser',
        'compact-recovery-browser',
        'space-browser',
        'native/acceptance',
      ]) {
        if (process.env.SPS_SCREENSHOTS)
          testEnv.SPS_SCREENSHOTS = join(process.env.SPS_SCREENSHOTS, name)
        console.log('installed browser suite', name)
        console.log(
          await collect(
            spawnTest(process.execPath, [join(tests, name + '.mjs')], {
              env: testEnv,
              timeout: 300000,
            }),
          ),
        )
      }
    }
    await npmRun('uninstall', '-g', 'specelys')
    verifyData()
    assert(!existsSync(entry))
    // Some npm versions install optional dependencies even for -g --omit.
    // Exercise an actual omitted tree, including the hoisted lookup location.
    const partial = join(dir, 'omitted')
    mkdirSync(partial)
    writeFileSync(join(partial, 'package.json'), '{"private":true}')
    await npmRun('install', '--prefix', partial, '--omit=optional', '--no-save', requested)
    const modules = join(partial, 'node_modules')
    const partialCLI = join(modules, 'specelys/bin/sps.mjs')
    assert(existsSync(partialCLI))
    assert(!existsSync(join(modules, runtime)))
    assert(!existsSync(join(modules, 'specelys/node_modules', runtime)))
    const missing = await collect(spawnTest(process.execPath, [partialCLI, 'doctor']), false)
    assert.match(missing, /缺少 SPS .*可选依赖/)
    verifyData()
    await npmRun('install', '-g', requested)
    verifyData()
    assert.equal(await collect(sps('--version')), version)
    await launch()
    await npmRun('uninstall', '-g', 'specelys')
    verifyData()
    passed = true
    console.log(
      'PASS',
      target,
      version,
      'install, restart, update, corrupt package, reinstall, uninstall',
    )
  } finally {
    registry.closeAllConnections()
    registry.close()
    assert.equal(realpathSync.native(dir), dir)
    assert.equal(dirname(dir), realpathSync.native(tmpdir()))
    if (passed) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    else console.error('Private test folder:', dir)
  }
}

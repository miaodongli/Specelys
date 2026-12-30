// Build one native tarball per runner. Only after receiving all three measured
// artifacts can the main package bind the exact binaries it is allowed to use.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { app, lock, runtimeLock } from '../agent/platform/distribution.mjs'
import { host, targets } from '../agent/platform/target.mjs'
import { hashFile, verifyRuntime, verifyTree } from '../agent/platform/package.mjs'
import { rustNotices } from './notices.mjs'
import bwrap from '../licenses/bwrap/sources.json' with { type: 'json' }
import manifest from '../package.json' with { type: 'json' }

const [, , kind, location = 'dist'] = process.argv
const output = resolve(location)
const { version, license, engines } = manifest
assert.match(version, /^\d+\.\d+\.\d+(-rc\.\d+)?$/)
assert.equal(manifest.private, true)
assert(['platform', 'main'].includes(kind))
assert(process.env.npm_execpath, 'Run through npm run pack:platform or pack:main')
const common = {
  version,
  license,
  engines,
  repository: { type: 'git', url: 'git+https://github.com/miaodongli/Specelys.git' },
  homepage: 'https://github.com/miaodongli/Specelys',
  publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/', tag: 'next' },
}
const json = (data) => JSON.stringify(data, null, 2) + '\n'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const parse = (name) => JSON.parse(readFileSync(join(output, name), 'utf8'))
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, 'stage-'))
const names = new Set()
function prepare(file) {
  assert.match(file, /^[a-zA-Z0-9_][a-zA-Z0-9_.@/-]*$/)
  assert(!file.split('/').some((n) => !n || n.startsWith('.')))
  assert(!names.has(file))
  names.add(file)
  const dest = join(stage, file)
  mkdirSync(dirname(dest), { recursive: true })
  return dest
}
function add(file, from = file, executable = false) {
  const source = join(app, from)
  assert(lstatSync(source).isFile(), from)
  const dest = prepare(file)
  copyFileSync(source, dest)
  chmodSync(dest, executable ? 0o755 : 0o644)
}
function write(file, data) {
  writeFileSync(prepare(file), data, { flag: 'wx' })
}

// Ship the corresponding source for the actual standalone helper. Fetch
// only during a developer build, with the same upstream revision as Core.
function helperSource() {
  assert.equal(bwrap.commit, lock.commit)
  const base = 'bwrap-source/'
  for (const file of ['musl-COPYRIGHT.txt', 'libcap-BSD.txt']) add(file, 'licenses/' + file)
  for (const file of ['README.md', 'sources.json']) add(base + file, 'licenses/bwrap/' + file)
  for (const file of ['Cargo.toml', 'Cargo.lock'])
    add(base + 'codex-rs/' + file, 'licenses/bwrap/' + file)
  for (const [path, hash] of Object.entries(bwrap.files)) {
    assert.match(path, /^codex-rs\/(?:bwrap|vendor\/bubblewrap)\/[a-zA-Z0-9_./-]+$/)
    const source = process.env.SPS_BWRAP_SOURCES
      ? readFileSync(join(process.env.SPS_BWRAP_SOURCES, path))
      : execFileSync('curl', [
          '-q',
          '--fail',
          '--silent',
          '--show-error',
          '--retry',
          '3',
          '--proto',
          '=https',
          '--max-time',
          '60',
          '--max-filesize',
          '524288',
          'https://raw.githubusercontent.com/openai/codex/' + lock.commit + '/' + path,
        ])
    assert.equal(digest(source), hash, path)
    write(base + path, source)
  }
}
function platform() {
  verifyRuntime(join(app, 'vendor/codex'), lock)
  verifyTree(
    join(app, 'vendor/licenses'),
    Object.fromEntries(Object.entries(lock.licenses).map(([k, v]) => [k, v.sha256])),
  )
  for (const name of Object.keys(lock.files))
    add('vendor/codex/' + name, 'vendor/codex/' + name, name !== lock.roles.metadata)
  for (const name of Object.keys(lock.licenses)) add('vendor/licenses/' + name)
  write('vendor/runtime-lock.json', json(lock))
  write('RUST-NOTICES.txt', rustNotices())
  if (host.id === 'linux-x64') helperSource()
  const binaries = {}
  for (const name of [host.backend, ...(host.native ? ['sps-native.node'] : [])]) {
    add('bin/' + name, 'bin/' + name, true)
    binaries[name] = hashFile(join(stage, 'bin', name))
  }
  return {
    name: host.package,
    ...common,
    os: [host.os],
    cpu: [host.cpu],
    description: 'Specelys native runtime for ' + host.id,
    spsBinaries: binaries,
    spsLock: digest(json(lock)),
  }
}
function main() {
  const optionalDependencies = {},
    spsPlatforms = {}
  for (const t of targets) {
    const record = parse(t.package + '.json')
    const pkg = record.manifest
    assert.equal(pkg.name, t.package)
    assert.equal(pkg.version, version)
    assert.equal(pkg.spsLock, digest(json(runtimeLock(t))))
    assert.equal(record.sha256, hashFile(join(output, t.package + '-' + version + '.tgz')))
    assert.equal(record.commit, commit)
    optionalDependencies[t.package] = version
    spsPlatforms[t.id] = digest(json(pkg))
  }
  add('bin/sps.mjs', 'bin/sps.mjs', true)
  const sources = execFileSync('git', ['ls-files', '-z', '--', 'agent'], {
    cwd: app,
    encoding: 'utf8',
  }).split('\0')
  for (const file of sources) if (file.endsWith('.mjs')) add(file)
  for (const file of [
    'agent/models.json',
    'agent/input-types.json',
    'agent/platform/archives.json',
    'vendor/runtime-lock.json',
  ])
    add(file)
  for (const file of readdirSync(join(app, 'web-dist'), { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue
    const key = (file.parentPath.slice(join(app, 'web-dist').length + 1) + '/' + file.name)
      .replaceAll('\\', '/')
      .replace(/^\//, '')
    if (key === 'THIRD-PARTY.md') {
      add('WEB-NOTICES.md', 'web-dist/' + key)
      continue
    }
    assert(
      file.isFile() &&
        /^(?:index\.html|(?:assets\/)?[\w.-]+\.(?:js|css|svg|woff2?|ttf|png))$/.test(key),
      key,
    )
    add('web-dist/' + key)
  }
  assert(names.has('web-dist/index.html') && names.has('WEB-NOTICES.md'))
  add('README.md')
  add('KaTeX-fonts-OFL.txt', 'licenses/KaTeX-fonts-OFL.txt')
  return {
    name: manifest.name,
    ...common,
    description: manifest.description,
    type: 'module',
    bin: manifest.bin,
    optionalDependencies,
    spsPlatforms,
  }
}
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim()
try {
  add('LICENSE')
  add('NOTICE')
  const pkg = kind === 'platform' ? platform() : main()
  write('package.json', json(pkg))
  for (const file of names) {
    if (!/\.(?:mjs|js|json|html|css|md)$/.test(file)) continue
    const data = readFileSync(join(stage, file), 'utf8')
    if (
      /(?:\/home\/[a-z0-9._-]+\/(?![.]specelys)|[a-z]:[\\/]+Users[\\/]+[a-z0-9._-]+[\\/]|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9_-]{32,}|gh[pousr]_[a-zA-Z0-9]{22,}|npm_[a-zA-Z0-9]{25,})/i.test(
        data,
      )
    )
      throw Error('拒绝将敏感内容打包 ' + file)
  }
  const [archive] = JSON.parse(
    execFileSync(
      process.execPath,
      [
        process.env.npm_execpath,
        'pack',
        '--json',
        '--ignore-scripts',
        '--pack-destination',
        output,
      ],
      { cwd: stage, encoding: 'utf8', maxBuffer: 4 << 20 },
    ),
  )
  assert.equal(archive.filename, pkg.name + '-' + version + '.tgz')
  assert.deepEqual(archive.files.map((f) => f.path).sort(), [...names].sort())
  const { filename, integrity, size, unpackedSize, entryCount } = archive
  const file = join(output, basename(filename))
  const record = {
    commit,
    manifest: pkg,
    filename,
    integrity,
    sha256: hashFile(file),
    size,
    unpackedSize,
    entryCount,
    builder: { host: host.id, node: process.version, core: lock.version, coreCommit: lock.commit },
    files: archive.files.map(({ path, size, mode }) => ({ path, size, mode })),
  }
  writeFileSync(join(output, pkg.name + '.json'), json(record))
  console.log(filename, size, 'bytes, unpacked', unpackedSize, 'SHA256', record.sha256)
} finally {
  rmSync(stage, { recursive: true, force: true })
}

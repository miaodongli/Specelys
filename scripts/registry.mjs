// A release is always an existing, measured tarball. Never repack or delete.
// This command also runs without authentication for preflight and verification.
import { strict as assert } from 'node:assert'
import { readFileSync, lstatSync, createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../package.json' with { type: 'json' }

const [action, folder, verification] = process.argv.slice(2)
assert(['audit', 'verify', 'publish', 'promote'].includes(action))
const mutating = ['publish', 'promote'].includes(action)
const root = resolve(folder)
const registry = 'https://registry.npmjs.org/'
const version = manifest.version
const channel = version.includes('-rc.') ? 'next' : 'release-test'
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const packages = ['specelys-linux-x64', 'specelys-win32-x64', 'specelys-darwin-arm64', 'specelys']
const records = new Map()
assert.match(version, /^0\.20\.0(?:-rc\.[1-9]\d*)?$/)
if (mutating) {
  assert.equal(process.env.GITHUB_ACTIONS, 'true')
  assert.equal(process.env.GITHUB_REPOSITORY, 'miaodongli/Specelys')
  assert.equal(process.env.GITHUB_REF, 'refs/heads/main')
  assert.equal(process.env.GITHUB_SHA, revision)
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(process.env.GITHUB_ACTOR, 'miaodongli')
  assert.equal(process.env.PHASE, action)
  assert.ok(process.env.ACTIONS_ID_TOKEN_REQUEST_URL)
  assert.ok(process.env.SPS_NPM_CLI)
  if (action === 'promote') assert.equal(channel, 'release-test')
}
for (const name of packages) {
  const record = JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'))
  const m = record.manifest
  assert.equal(record.commit, revision)
  assert.equal(record.builder.core, '0.180.0')
  assert.match(record.builder.node, /^v\d+\.\d+\.\d+$/)
  assert.equal(record.builder.host, name === 'specelys' ? 'linux-x64' : name.slice(9))
  assert.equal(record.files.length, record.entryCount)
  const entries = new Set(record.files.map((f) => f.path))
  for (const file of ['package.json', 'NOTICE', 'LICENSE']) assert(entries.has(file))
  if (name === 'specelys') {
    for (const file of ['bin/sps.mjs', 'README.md', 'WEB-NOTICES.md', 'web-dist/index.html'])
      assert(entries.has(file), file)
  } else {
    for (const file of [
      'vendor/licenses/NOTICE',
      'vendor/licenses/LICENSE',
      'RUST-NOTICES.txt',
      'vendor/runtime-lock.json',
    ])
      assert(entries.has(file), file)
  }
  for (const file of entries)
    assert(
      !/(^|\/)(?:[.]|node_modules|sdk|docs|tests|examples|AGENTS\.md|.*\.(?:log|sqlite|db|tgz)$)/.test(
        file,
      ),
      file,
    )
  assert.equal(m.version, version)
  if (name === 'specelys') assert(entries.has('KaTeX-fonts-OFL.txt'))
  if (name === 'specelys-linux-x64') {
    for (const file of [
      'libcap-BSD.txt',
      'musl-COPYRIGHT.txt',
      'vendor/licenses/bubblewrap-LICENSE',
      'bwrap-source/codex-rs/vendor/bubblewrap/bubblewrap.c',
      'bwrap-source/codex-rs/bwrap/build.rs',
    ])
      assert(entries.has(file), file)
  }
  assert.equal(m.name, name)
  assert.equal(m.license, 'Apache-2.0')
  assert.equal(m.repository.url, 'git+https://github.com/miaodongli/Specelys.git')
  assert.equal(m.publishConfig.registry, registry)
  assert.equal(m.publishConfig.access, 'public')
  assert.equal(m.private, undefined)
  assert.equal(m.scripts, undefined)
  assert.equal(m.dependencies, undefined)
  assert.equal(record.filename, name + '-' + version + '.tgz')
  if (name === 'specelys') {
    assert.deepEqual(
      m.optionalDependencies,
      Object.fromEntries(packages.slice(0, 3).map((n) => [n, version])),
    )
    for (const [key, r] of records) {
      const digest = createHash('sha256')
        .update(JSON.stringify(r.manifest, null, 2) + '\n')
        .digest('hex')
      assert.equal(m.spsPlatforms[key.slice('specelys-'.length)], digest)
    }
  } else {
    assert.equal('specelys-' + m.os[0] + '-' + m.cpu[0], name)
    assert.equal(m.optionalDependencies, undefined)
  }
  const file = join(root, record.filename)
  if (action !== 'verify') {
    const meta = lstatSync(file)
    assert(meta.isFile() && meta.nlink === 1)
    assert.equal(meta.size, record.size)
    const sha256 = createHash('sha256'),
      sha512 = createHash('sha512')
    for await (const block of createReadStream(file)) {
      sha256.update(block)
      sha512.update(block)
    }
    assert.equal(sha256.digest('hex'), record.sha256)
    assert.equal('sha512-' + sha512.digest('base64'), record.integrity)
  }
  records.set(name, record)
  console.log(name, version, record.size, 'bytes', record.sha256)
}
async function remote(name) {
  const response = await fetch(registry + name, {
    redirect: 'error',
    headers: { 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(30000),
  })
  if (response.status === 404) return null
  assert.equal(response.status, 200)
  const json = await response.json()
  assert.equal(json.name, name)
  assert(
    json.maintainers?.some((person) => person.name === 'miaodongli'),
    'Unknown package owner',
  )
  return json
}
function matches(name, data) {
  const v = data?.versions?.[version]
  if (!v) return false
  const local = records.get(name)
  for (const key of [
    'name',
    'version',
    'license',
    'os',
    'cpu',
    'bin',
    'spsPlatforms',
    'spsBinaries',
    'spsLock',
    'optionalDependencies',
  ]) {
    assert.deepEqual(v[key], local.manifest[key], name + ' ' + key)
  }
  assert.equal(v.dist.integrity, local.integrity)
  assert.equal(v.dist.tarball, registry + name + '/-/' + local.filename)
  return true
}
async function confirmed(name, tag) {
  for (let n = 0; n < 10; n++) {
    const data = await remote(name)
    if (matches(name, data) && data['dist-tags'][tag] === version) {
      const v = data.versions[version]
      if (tag !== 'latest') assert.notEqual(data['dist-tags'].latest, version)
      console.log(
        name,
        v.dist.integrity,
        'tags',
        JSON.stringify(data['dist-tags']),
        'attestations',
        !!v.dist.attestations,
      )
      return
    }
    if (n < 9) await delay(2500)
  }
  throw Error('Registry has not confirmed ' + name + ' ' + tag)
}
if (action === 'verify') {
  assert([channel, 'latest'].includes(verification))
  for (const name of packages) await confirmed(name, verification)
}
if (mutating) {
  const promote = action === 'promote'
  const tag = promote ? 'latest' : channel
  const pending = []
  for (const name of packages) {
    const data = await remote(name)
    if (matches(name, data)) {
      if (data['dist-tags'][tag] === version) continue
      assert(
        promote && data['dist-tags'][channel] === version,
        'Published tarball needs manual tag review',
      )
    } else {
      assert(!promote)
      if (channel === 'release-test') assert.match(data?.['dist-tags'].next, /^0\.20\.0-rc\.\d+$/)
    }
    assert(!data?.['dist-tags'].latest, 'Review existing latest before first promotion')
    pending.push(name)
  }
  for (const name of pending) {
    const args = promote
      ? ['dist-tag', 'add', name + '@' + version, 'latest']
      : [
          'publish',
          '--access',
          'public',
          '--tag',
          channel,
          '--ignore-scripts',
          '--provenance',
          join(root, records.get(name).filename),
        ]
    execFileSync(process.execPath, [process.env.SPS_NPM_CLI, ...args, '--registry=' + registry], {
      stdio: 'inherit',
    })
    await confirmed(name, tag)
  }
  for (const name of packages) await confirmed(name, tag)
}

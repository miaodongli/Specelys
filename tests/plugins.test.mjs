import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { sandbox, makePackage } from './isolation-fixture.mjs'
const leftovers = (base) =>
  readdirSync(base).filter((n) => /^\.(install-|remove-|stage-|pending-)/.test(n))

test('外部目录下载校验、并发安装、停用和卸载均核对安装标识', async (t) => {
  const { id, home, plugin, state, post, manage, run, headers, url } = await sandbox(t, {
    absent: true,
  })
  const meta = await state()
  assert(meta.available && !meta.installed && !meta.enabled)
  assert(!existsSync(dirname(plugin)))
  for (const data of [
    { id: '../shapes', action: 'install' },
    { id, action: 'install', path: '/tmp' },
    { id: 'missing', action: 'install' },
  ])
    assert((await post('/api/plugins', data)).status >= 400)
  assert(!existsSync(dirname(plugin)))
  const res = await post('/api/plugins/download', { id })
  assert.equal(res.status, 200)
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await res.arrayBuffer()))
      .digest('hex'),
    meta.sha256,
  )
  assert.equal((await state()).installed, false)
  const installs = await Promise.all([manage('install', meta), manage('install', meta)])
  assert.deepEqual(installs.map((r) => r.status).sort(), [200, 409])
  const first = await state()
  assert(first.enabled)
  assert((await fetch(url + '/api/plugins/' + id + '/' + first.generation, { headers })).ok)
  const userFile = join(home, '.specelys', 'user-files-preserved')
  writeFileSync(userFile, 'keep')
  assert.equal((await manage('disable')).status, 200)
  assert(!(await state()).enabled)
  assert(existsSync(join(plugin, 'run')))
  assert.equal((await run({ generation: first.generation })).status, 409)
  assert.equal((await manage('enable')).status, 200)
  assert((await state()).enabled)
  assert.equal((await manage('uninstall', first)).status, 409)
  assert.equal((await manage('uninstall')).status, 200)
  assert(!(await state()).installed)
  assert(!existsSync(plugin))
  assert.equal(readFileSync(userFile, 'utf8'), 'keep')
  assert.deepEqual(leftovers(dirname(plugin)), [])
})
test('无法卸载同名的非受管目录或软链接', async (t) => {
  for (const linked of [false, true]) {
    const { plugin, home, manage } = await sandbox(t, { absent: true })
    const dir = linked ? join(home, 'private') : plugin
    mkdirSync(dir, { recursive: true })
    if (linked) {
      mkdirSync(dirname(plugin), { recursive: true })
      symlinkSync(dir, plugin)
      writeFileSync(
        join(dir, '.sps-installed.json'),
        '{"id":"shapes","version":"1.0.0","enabled":true}',
      )
    }
    const note = join(dir, 'preserve')
    writeFileSync(note, 'unchanged')
    for (const op of ['uninstall', 'install', 'enable', 'disable'])
      assert.equal((await manage(op)).status, 409)
    assert.equal(readFileSync(note, 'utf8'), 'unchanged')
  }
})
test('拒收损坏、缺少界面或操作、不兼容、链接和截断的包', async (t) => {
  const { plugin, home, first, manage, offline } = await sandbox(t, { absent: true })
  writeFileSync(first.archive, Buffer.alloc(first.bytes.length))
  assert.equal((await manage('install')).status, 422)
  for (const custom of [
    { noGui: true },
    { noWorker: true },
    { manifest: { permissions: ['network'] } },
    { manifest: { operations: [] } },
    { manifest: { protocol: { min: 2, max: 3 } } },
    {
      extra: (dir) => {
        symlinkSync('/tmp', join(dir, 'link'))
        return ['link']
      },
    },
  ]) {
    const file = makePackage(home, '1.0.0', custom)
    assert.equal((await offline(file.bytes)).status, 422)
  }
  assert.equal((await offline(first.bytes.subarray(0, -6))).status, 422)
  assert.equal((await offline(Buffer.concat([first.bytes, Buffer.from('bad')]))).status, 422)
  assert(!existsSync(plugin))
  assert.deepEqual(leftovers(dirname(plugin)), [])
  assert.equal((await offline(first.bytes)).status, 200)
  assert.equal((await offline(first.bytes)).status, 409)
})
test('新版只提示，损坏的更新保留旧版，主动升级保持停用状态且旧调用失效', async (t) => {
  const { home, manage, state, plugin, run, halt, start } = await sandbox(t)
  const original = await state()
  const newer = makePackage(home, '1.1.0')
  newer.publish()
  await halt()
  await start()
  const candidate = await state()
  assert(candidate.update)
  assert.equal(candidate.installedVersion, '1.0.0')
  assert.equal(candidate.generation, original.generation)
  assert.equal((await manage('update', original)).status, 409)
  writeFileSync(newer.archive, Buffer.alloc(newer.info.size))
  assert.equal((await manage('update')).status, 422)
  assert.equal((await state()).generation, original.generation)
  assert.equal((await run()).status, 200)
  newer.publish()
  assert.equal((await manage('disable')).status, 200)
  assert.equal((await manage('update')).status, 200)
  const after = await state()
  assert(!after.enabled && !after.update)
  assert.equal(after.installedVersion, '1.1.0')
  assert.notEqual(after.generation, candidate.generation)
  unlinkSync(join(home, '.specelys/market/catalog.json'))
  assert.equal((await manage('enable')).status, 200)
  assert.equal((await run({ generation: original.generation })).status, 409)
  assert.equal((await run()).status, 200)
  assert.deepEqual(leftovers(dirname(plugin)), [])
})
test('升级解包期间服务中断，重启可用旧版本，清理本次暂存，保留用户目录', async (t) => {
  const s = await sandbox(t, { direct: true })
  const base = dirname(s.plugin)
  const note = join(base, '.unrelated')
  writeFileSync(note, 'preserve')
  const first = await s.state()
  const pack = makePackage(s.home, '1.2.0', {
    extra: (dir) => {
      writeFileSync(join(dir, 'payload.bin'), Buffer.alloc(32 * 1024 * 1024, 35))
      return ['payload.bin']
    },
  })
  pack.publish()
  const pending = s.manage('update').catch((e) => e)
  let seen = false
  for (let i = 0; i < 1500 && !seen; i++) {
    seen = leftovers(base).some((n) => existsSync(join(base, n, 'contents', 'payload.bin')))
    if (!seen) await wait(2)
  }
  assert(seen, '未进入临时解包阶段')
  await s.halt('SIGKILL')
  await pending
  await s.start()
  assert.equal((await s.state()).generation, first.generation)
  assert.equal((await s.run()).status, 200)
  assert.deepEqual(leftovers(base), [])
  assert.equal(readFileSync(note, 'utf8'), 'preserve')
  assert.equal((await s.manage('update')).status, 200)
  assert.equal((await s.state()).installedVersion, '1.2.0')
})

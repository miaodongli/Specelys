import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { hashFile } from '../agent/platform/package.mjs'
import { host, lockMaintenance } from '../scripts/platform/index.mjs'
import { acquire } from '../scripts/core/upstream.mjs'
import { registry } from '../scripts/core/transactions.mjs'
import {
  pin,
  contractName,
  lockName,
  releaseUrl,
  assetNames,
  writeJson,
  verifyVendor,
  fingerprint,
  vendor,
  verifyAsset,
} from '../scripts/core/package.mjs'

// Tiny inert files exercise the production checks and real filesystem
// exchange. Real official release behavior is tested separately in core:verify.
function fixture(t) {
  const base = realpathSync(tmpdir())
  const dir = mkdtempSync(join(base, 'sps-switch-'))
  t.after(() => {
    assert.equal(realpathSync(dir), dir)
    assert.equal(dirname(dir), base)
    rmSync(dir, { recursive: true })
  })
  const mock = (where, v) => {
    const lock = pin()
    lock.version = v
    for (const [key, name] of Object.entries(assetNames)) {
      const file = key === 'archive' ? lock.archive : lock.compatibility[key]
      file.url = releaseUrl(v, name)
    }
    mkdirSync(where, { recursive: true })
    for (const key of ['licenses', contractName])
      cpSync(join(vendor, key), join(where, key), { recursive: true })
    for (const [role, name] of Object.entries(lock.roles)) {
      const path = join(where, host.runtime, name)
      mkdirSync(dirname(path), { recursive: true })
      const meta = {
        layoutVersion: 1,
        version: v,
        target: host.target,
        variant: host.variant,
        entrypoint: lock.roles.entrypoint,
        execServer: lock.roles.execServer,
        resourcesDir: dirname(lock.roles.sandbox),
        pathDir: dirname(lock.roles.search),
      }
      writeFileSync(path, role === 'metadata' ? JSON.stringify(meta) : role + v, { mode: 0o700 })
      lock.files[name] = hashFile(path)
    }
    writeJson(join(where, lockName), lock)
    verifyVendor(where)
  }
  const from = '1.0.0',
    to = '1.0.1'
  const current = join(dir, 'vendor')
  const slot = join(dir, 'stage-ABC123')
  const other = join(slot, 'vendor')
  mock(current, from)
  mock(other, to)
  const before = fingerprint(current),
    after = fingerprint(other)
  writeJson(join(dir, 'previous.json'), { slot: 'stage-ABC123', from, before, to, after })
  return { current, other, slot, dir, store: registry(current, dir), from, to, before, after }
}
test('归档缺失、非普通文件、截断、同长度坏摘要均不能安装，原锁保持原样', (t) => {
  const { dir, current, before } = fixture(t)
  const path = join(dir, 'missing')
  const spec = { url: pin().archive.url, bytes: 4, sha256: hashFile(join(current, contractName)) }
  assert.throws(() => acquire(spec, dir, path), /缺失/)
  assert.throws(() => verifyAsset(dir, spec), /缺失/)
  writeFileSync(path, 'abcd')
  spec.sha256 = hashFile(path)
  verifyAsset(path, spec)
  for (const bad of ['x', 'bad!']) {
    writeFileSync(path, bad)
    assert.throws(() => acquire(spec, dir, path), /校验/)
  }
  assert.equal(fingerprint(current), before)
})
test('未完成行为验证不能采用，校验后替换程序或改清单均拒绝', (t) => {
  const { current, before, store, to, slot, other } = fixture(t)
  store.stage(to, slot)
  assert.throws(() => store.adopt(to), /验收记录/)
  const file = join(other, host.runtime, pin(other).roles.entrypoint)
  writeFileSync(file, 'damaged')
  assert.throws(() => store.adopt(to), /校验/)
  const info = pin(other)
  info.files[info.roles.entrypoint] = hashFile(file)
  writeJson(join(other, lockName), info)
  assert.throws(() => store.adopt(to), /已变化/)
  assert.equal(fingerprint(current), before)
})
test('沙箱无执行权限、角色删除、许可缺失与协议基线改写都会阻止切换', (t) => {
  const { current, before, store, other } = fixture(t)
  const file = join(other, host.runtime, pin(other).roles.sandbox)
  chmodSync(file, 0o600)
  assert.throws(() => store.rollback())
  chmodSync(file, 0o700)
  const notice = join(other, 'licenses', 'NOTICE')
  const bytes = readFileSync(notice)
  unlinkSync(notice)
  assert.throws(() => store.rollback(), /文件/)
  writeFileSync(notice, bytes)
  const schema = join(other, contractName)
  const copy = readFileSync(schema)
  writeFileSync(schema, '{}')
  assert.throws(() => store.rollback(), /基线/)
  writeFileSync(schema, copy)
  unlinkSync(file)
  assert.throws(() => store.rollback(), /文件/)
  assert.equal(fingerprint(current), before)
})
test('维护锁阻止并发修改，关闭描述符后恢复', (t) => {
  const { dir } = fixture(t)
  const release = lockMaintenance(dir)
  try {
    assert.throws(() => lockMaintenance(dir), /维护/)
  } finally {
    release()
  }
  lockMaintenance(dir)()
})
for (const point of ['prepared', 'exchanged']) {
  test('在原子切换 ' + point + ' 时杀死维护子进程，恢复为完整旧版或新版并可回退', (t) => {
    const { current, before, after, other, dir, store } = fixture(t)
    const module = new URL('../scripts/core/transactions.mjs', import.meta.url)
    const script =
      'import {registry} from ' +
      JSON.stringify(module.href) +
      "; registry(process.argv[1],process.argv[2]).rollback(point=>{if(point===process.argv[3]) process.kill(process.pid,'SIGKILL')})"
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', script, current, dir, point],
      { encoding: 'utf8' },
    )
    assert.equal(child.signal, 'SIGKILL', child.stderr)
    assert.ok(store.needsRecovery())
    assert.throws(() => store.rollback(), /未核对/)
    assert.equal(fingerprint(current), point === 'prepared' ? before : after)
    assert.ok(store.recover())
    assert.ok(!store.needsRecovery())
    assert.equal(store.recover(), undefined)
    verifyVendor(current)
    verifyVendor(other)
    if (point === 'prepared') store.rollback()
    assert.equal(fingerprint(current), after)
    assert.equal(fingerprint(other), before)
    store.rollback()
    assert.equal(fingerprint(current), before)
    assert.equal(fingerprint(other), after)
  })
}

test('重新验收中断或失败后撤销旧通过记录，拒绝带病采用', (t) => {
  const { current, before, store, to, slot, dir } = fixture(t)
  const ticket = store.stage(to, slot)
  const file = join(dir, 'candidate-' + to + '.json')
  writeJson(file, { ...ticket, verified: { build: 'previous', tests: 1 } })
  // The inert candidate has no working App Server, so the real probe cannot
  // pass. An interrupted recheck must also have already dropped the old proof.
  assert.throws(() => store.verify(to, {}))
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(file, 'utf8')), 'verified'), false)
  assert.throws(() => store.adopt(to), /验收记录/)
  assert.equal(fingerprint(current), before)
})

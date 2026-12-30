import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkBoundaries, violations } from '../scripts/boundaries.mjs'
import { files, locations, sandbox, vault } from '../agent/platform/index.mjs'
import { selectHost } from '../agent/platform/target.mjs'
import { layout } from '../agent/platform/package.mjs'
import manifest from '../package.json' with { type: 'json' }
import { lock as pin } from '../agent/platform/distribution.mjs'

test('宿主与 SDK 不能重新耦合系统调用、供应商协议与实验字段', () => {
  assert.deepEqual(checkBoundaries(), [])
  for (const [name, fragment] of [
    ['agent/session.mjs', "import fs from 'node:fs'"],
    ['backend/src/agent.rs', 'use std::os::unix::fs::OpenOptionsExt;'],
    ['backend/src/new.rs', 'unsafe { libc::renameat2(a,b,c,d,e) }'],
    ['web/src/view.ts', 'const file = "/proc/self/fd/33"'],
    ['agent/task.mjs', "import { worker } from './platform/linux/new.mjs'"],
    ['agent/codex/runtime.mjs', 'const user = process.getuid()'],
    ['agent/library.mjs', 'client.rpc("turn/start", {})'],
    ['sdk/v1.js', 'const options={dynamicTools:[]}'],
    ['sdk/catalog.py', 'owner = os.geteuid()'],
    ['web/src/picker.ts', 'const owner = process.geteuid()'],
    ['web/src/task.ts', 'use("item/tool/call")'],
    ['agent/catalog.mjs', "import { Runtime } from './codex/runtime.mjs'"],
    ['agent/platform/linux/io.mjs', "import { Session } from '../../session.mjs'"],
    ['agent/codex/runtime.mjs', "const runtimeVersion = '0.180.0'"],
  ])
    assert.ok(violations(name, fragment).length, name)
})

test('发行目标必须有完整的文件、凭据、进程和隔离能力，未知平台拒绝启动', () => {
  const selected = selectHost()
  assert.equal(selected.id, pin.platform)
  assert.equal(selected.target, pin.target)
  assert.equal(selected.os, process.platform)
  assert.equal(selected.cpu, process.arch)
  assert.equal(selected.package, 'specelys-' + process.platform + '-' + process.arch)
  assert.equal(manifest.private, true)
  for (const os of ['win32', 'darwin', 'android', 'linux']) {
    for (const cpu of ['x64', 'arm64']) {
      if (['linux-x64', 'win32-x64', 'darwin-arm64'].includes(os + '-' + cpu)) {
        assert.equal(selectHost(os, cpu).id, os + '-' + cpu)
        continue
      }
      assert.throws(() => selectHost(os, cpu), /拒绝启动/)
    }
  }
  for (const fn of [
    files.PinnedRoot,
    files.openFile,
    files.walk,
    files.commit,
    files.temporary,
    locations.checkIdentity,
    locations.verifyWorkFd,
    locations.folders,
    locations.protectedProjectPaths,
    vault.readSecret,
    vault.seal,
    vault.update,
    sandbox.spawnIsolated,
    sandbox.terminate,
  ])
    assert.equal(typeof fn, 'function')
  for (const kind of Object.keys(pin.roles)) {
    const bad = structuredClone(pin)
    delete bad.roles[kind]
    assert.throws(() => layout(bad), /缺少必要/)
  }
  const invalid = structuredClone(pin)
  invalid.roles.sandbox = '../system/bwrap'
  assert.throws(() => layout(invalid))
  assert.throws(() => layout({ ...pin, target: 'unverified' }))
  assert.throws(() => layout({ ...pin, compatibility: {} }), /登录限制/)
})

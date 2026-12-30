// Synthetic round trip across real processes. Only the disposable CI keychain
// is used on macOS. The test never reads a pre-existing connection.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = resolve(process.argv[2])
const mode = process.argv[3]
const home = mode
  ? process.env.HOME
  : mkdtempSync(join(realpathSync.native(tmpdir()), 'sps-vault-'))
assert(home && home.includes('sps-vault-'))
if (process.platform === 'darwin') assert.equal(process.env.GITHUB_ACTIONS, 'true')
if (!mode) {
  if (process.platform === 'darwin')
    execFileSync('/bin/bash', [fileURLToPath(new URL('ci-keychain.sh', import.meta.url))], {
      env: { ...process.env, HOME: home },
      stdio: 'inherit',
      timeout: 20000,
    })
  for (const step of ['save', 'reopen']) {
    console.log('Synthetic credentials:', step)
    execFileSync(process.execPath, [process.argv[1], root, step], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: 'inherit',
      timeout: 22000,
      windowsHide: true,
    })
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
} else {
  const vault = await import(pathToFileURL(join(root, 'agent/platform/vault.mjs')))
  const provider = 'test_native'
  const storage = vault.storageMode()
  if (process.platform === 'darwin') assert.equal(storage, 'keychain')
  if (process.platform === 'win32') assert.equal(storage, 'dpapi')
  const fixture = 'only-for-' + process.platform
  if (mode === 'save') {
    assert.equal(vault.readSecret(provider), undefined)
    if (storage === 'keychain') {
      const { native } = await import(pathToFileURL(join(root, 'agent/platform/native.mjs')))
      const lease = native.lock(join(home, 'test.lock'))
      lease.close()
      console.log('Native lock passed')
      const label = randomBytes(32).toString('hex')
      assert.throws(
        () => native.wrappingKey(label, false, randomBytes(32)),
        /keychain lookup \(-25300\)/,
      )
      console.log('Keychain returned item not found')
      const test = native.wrappingKey(label, true, randomBytes(32))
      assert.equal(test.length, 32)
      console.log('Keychain add passed')
      assert(test.equals(native.wrappingKey(label, false, randomBytes(32))))
      test.fill(0)
      console.log('Keychain lookup passed')
    }
    console.log('Sealing a synthetic record', storage)
    const secret = vault.seal(provider, storage, fixture)
    if (storage !== 'file') assert.notEqual(secret, fixture)
    vault.update(provider, null, { provider, storage, secret, id: randomUUID() }, () => {})
    console.log('Atomic record written')
  } else {
    assert.equal(mode, 'reopen')
    const record = vault.readSecret(provider)
    assert.equal(record.storage, storage)
    assert(vault.openSecret(record) === fixture)
    if (storage === 'keychain')
      assert.throws(() => vault.openSecret({ ...record, provider: 'wrong' }))
    console.log('Recovered using the native credential store')
  }
}

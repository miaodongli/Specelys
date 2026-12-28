// Copied into the disposable package by verify.mjs. Never run against a
// logged-in home. This probe sends no turn/start or model traffic.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { Runtime } from '../../agent/codex/runtime.mjs'
assert.equal(process.env.SPS_CORE_PROBE, 'isolated')
assert.equal(process.env.HOME, '/tmp')
assert.ok(!existsSync('/tmp/.specelys'))
assert.ok(!existsSync('/tmp/.codex'))
const runtime = new Runtime({ provider: 'codex' })
try {
  await runtime.start()
  const { config } = await runtime.rpc('config/read', { includeLayers: false })
  assert.equal(config.forced_login_method, 'chatgpt')
  assert.equal(config.approval_policy, 'never')
  assert.equal(config.default_permissions, 'sps')
  assert.equal(config.permissions.sps.network.enabled, false)
  const roots = Object.entries(config.permissions.sps.filesystem).filter(([, v]) => v !== null)
  assert.deepEqual(Object.fromEntries(roots), {
    ':root': 'read',
    '/tmp': 'write',
    '/work': 'write',
    '/private': 'deny',
  })
  assert.equal(config.shell_environment_policy.inherit, 'core')
  assert.deepEqual(config.shell_environment_policy.exclude, ['SPS_*', 'CODEX_HOME'])
  assert.equal(config.history.persistence, 'none')
  assert.equal(config.agents.enabled, false)
  assert.equal(config.analytics.enabled, false)
  for (const key of [
    'multi_agent',
    'multi_agent_v2',
    'remote_control',
    'remote_plugin',
    'daemon_updates',
    'plugin_discovery_prefetch',
  ]) {
    assert.equal(config.features[key], false, key)
  }
  await assert.rejects(
    runtime.rpc('account/login/start', { type: 'apiKey', apiKey: 'sps-invalid-isolation-probe' }),
  )
  const account = await runtime.rpc('account/read', { refreshToken: false })
  assert.equal(account.account ?? null, null)
  const rows = []
  let cursor
  do {
    const result = await runtime.rpc('model/list', { includeHidden: false, limit: 100, cursor })
    assert.ok(Array.isArray(result.data))
    rows.push(...result.data)
    cursor = result.nextCursor
    assert.ok(rows.length < 500)
  } while (cursor)
  const models = rows
    .filter((row) => !row.hidden)
    .map((row) => {
      const {
        id,
        model,
        displayName,
        defaultReasoningEffort,
        supportedReasoningEfforts,
        isDefault,
      } = row
      assert.ok((model || id) && displayName && Array.isArray(supportedReasoningEfforts))
      return [
        model || id,
        displayName,
        defaultReasoningEffort,
        supportedReasoningEfforts.map((v) => v.reasoningEffort).join(' '),
        ...(isDefault ? [true] : []),
      ]
    })
  assert.ok(models.length)
  await runtime.rpc('account/logout', null)
  console.log(JSON.stringify(models))
} finally {
  runtime.stop()
}

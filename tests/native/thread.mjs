// Starts the actual packaged App Server against loopback only. No model call
// is made until the startup contract has been verified.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
const root = resolve(process.argv[2])
const dir = mkdtempSync(join(realpathSync(tmpdir()), 'sps-thread-'))
process.env.HOME = dir
process.env.USERPROFILE = dir
process.env.SPS_TRANSFER = dir
process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:1'
const { newTransport, CodexThread } = await import(
  pathToFileURL(join(root, 'agent/codex/index.mjs'))
)
const config = { provider: 'deepseek', key: 'sps-local-fixture', model: 'deepseek-flash' }
const runtime = newTransport(config)
const tool = {
  name: 'sps_test',
  description: 'Local test',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
}
const thread = new CodexThread(runtime, config, () => {})
try {
  await thread.open({ instructions: 'Test', tools: [tool] })
  assert.ok(thread.threadId)
  console.log('Packaged thread handshake passed')
} finally {
  thread.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}

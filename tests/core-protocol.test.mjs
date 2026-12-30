import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  compareContract,
  projectContract,
  requests,
  notifications,
  switches,
} from '../scripts/core/protocol.mjs'
import { contract, root, verifyVendor } from '../scripts/core/package.mjs'

const base = contract()
test('锁定快照必须覆盖适配器所有直接请求、事件、配置和实验项', () => {
  verifyVendor(undefined, false)
  const dir = join(root, 'agent', 'codex')
  const src = readdirSync(dir)
    .filter((name) => name.endsWith('.mjs'))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n')
  const found = new Set(
    [...src.matchAll(/(?:\.rpc\(\s*|method:\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]),
  )
  for (const name of ['POST', 'initialized']) found.delete(name)
  assert.deepEqual(
    [...found].sort(),
    Object.keys(requests)
      .filter((m) => m !== 'config/read')
      .sort(),
  )
  const events = new Set(
    [...src.matchAll(/method\s*(?:===|!==)\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
  )
  events.delete('POST') // HTTP adapter, not an App Server method.
  assert.deepEqual([...events].sort(), [...Object.keys(notifications), 'item/tool/call'].sort())
  assert.deepEqual(
    [...new Set([...src.matchAll(/features\.(\w+)=/g)].map((m) => m[1]))].sort(),
    [...switches].sort(),
  )
  for (const path of [...found, ...events]) assert.ok(base[path] && !base[path].missing, path)
  for (const flag of switches) assert.ok(base['config features.' + flag])
  assert.ok(Object.keys(base).length >= 290)
  assert.ok(compareContract(base, base).ok)
  for (const name of [
    'thread/start params dynamicTools',
    'thread/start params environments',
    'thread/start params isolatedDynamicTools',
    'thread/start result isolatedDynamicTools',
    'turn/start params collaborationMode',
  ])
    assert.ok(base[name].experimental)
  for (const name of ['thread/inject_items', 'item/tool/call', 'turn/interrupt', 'turn/steer'])
    assert.ok(!base[name].experimental)
})

test('拒绝删除方法、必填变化、结果类型漂移、工具形状或权限契约破坏', () => {
  for (const [path, transform] of [
    ['thread/inject_items', () => undefined],
    ['thread/start params environments', () => undefined],
    ['thread/start result isolatedDynamicTools', () => undefined],
    ['thread/start result sandbox.@readOnly.networkAccess', () => undefined],
    ['thread/compact/start params threadId', () => undefined],
    ['config model_auto_compact_token_limit', () => undefined],
    ['config model_auto_compact_token_limit_scope', () => undefined],
    ['config model_post_turn_compact_threshold_percent', () => undefined],
    ['thread/tokenUsage/updated params tokenUsage.modelContextWindow', () => undefined],
    ['thread/tokenUsage/updated params tokenUsage.last.inputTokens', () => undefined],
    ['turn/started params turn.id', () => undefined],
    ['config features.memories', () => undefined],
    ['config memories.use_memories', () => undefined],
    ['config memories.generate_memories', () => undefined],
    ['thread/start params', (x) => ({ ...x, required: ['newMandatory'] })],
    ['turn/start params input.[].@text', (x) => ({ ...x, required: [...x.required, 'language'] })],
    ['turn/steer params expectedTurnId', (x) => ({ ...x, type: 'integer' })],
    [
      'turn/completed params turn',
      (x) => ({ ...x, required: x.required.filter((k) => k !== 'id') }),
    ],
    [
      'turn/completed params turn.status',
      (x) => ({ ...x, enum: x.enum.filter((v) => v !== 'completed') }),
    ],
    ['item/agentMessage/delta params delta', (x) => ({ ...x, type: 'object' })],
    ['item/reasoning/summaryTextDelta params delta', () => undefined],
    ['item/completed params item.@agentMessage.text', () => undefined],
    [
      'thread/start params dynamicTools.[].@function.inputSchema',
      (x) => ({ ...x, type: 'string' }),
    ],
    ['item/tool/call params arguments', (x) => ({ ...x, type: 'string' })],
    ['item/tool/call result @contentItems.success', (x) => ({ ...x, type: 'string' })],
    [
      'item/tool/call result @contentItems.contentItems.[].@inputText.type',
      (x) => ({ ...x, enum: ['unsupported'] }),
    ],
    ['model/list result data.[].supportedReasoningEfforts.[].reasoningEffort', () => undefined],
    ['initialize params capabilities.experimentalApi', () => undefined],
    ['account/login/start result @chatgptDeviceCode.userCode', () => undefined],
    ['account/read params refreshToken', (x) => ({ ...x, experimental: true })],
    ['config profile network.enabled', () => undefined],
    ['config features.multi_agent', (x) => ({ ...x, type: 'string' })],
    ['config approval_policy', (x) => ({ ...x, enum: x.enum.filter((v) => v !== 'never') })],
  ]) {
    assert.ok(base[path], path)
    const next = { ...base, [path]: transform(base[path]) }
    const report = compareContract(base, next)
    assert.equal(report.ok, false, path)
    assert.equal(report.changes[0].level, 'breaking', path)
    assert.equal(report.changes[0].path, path)
  }
})

test('新增可选字段可放行，未知返回枚举需人工复核，实验接口转正可识别', () => {
  const next = structuredClone(base)
  next['turn/start params'].keys.push('futureOption')
  next['thread/start result'].keys.push('extra')
  delete next['thread/start params dynamicTools'].experimental
  const compatible = compareContract(base, next)
  assert.ok(compatible.ok)
  assert.equal(compatible.changes.length, 3)
  next['turn/completed params turn.status'].enum.push('unknown')
  const review = compareContract(base, next)
  assert.equal(review.ok, false)
  assert.ok(review.changes.some((v) => v.level === 'review'))
})

test('直接读取 Schema 的本地引用、可空数组、联合标签与实验字段，拒绝缺失方法', () => {
  const tool = {
    type: 'object',
    required: ['type', 'name'],
    properties: { type: { enum: ['function'], type: 'string' }, name: { type: 'string' } },
  }
  const schema = {
    definitions: {
      ClientRequest: {
        oneOf: [
          {
            type: 'object',
            properties: {
              id: { type: 'string' },
              method: { type: 'string', enum: ['thread/start'] },
              params: { $ref: '#/definitions/v2/Start' },
            },
          },
        ],
      },
      v2: {
        Start: {
          type: 'object',
          properties: { dynamicTools: { type: ['array', 'null'], items: { oneOf: [tool] } } },
        },
      },
    },
  }
  const read = (full, stable) =>
    Object.fromEntries(
      Object.entries(projectContract({ full, stable, config: { definitions: {} } })).filter(
        ([name]) =>
          [
            'thread/start',
            'thread/start params',
            'thread/start params dynamicTools',
            'thread/start params dynamicTools.[].@function.name',
          ].includes(name),
      ),
    )
  const stable = structuredClone(schema)
  delete stable.definitions.v2.Start.properties.dynamicTools
  const first = read(schema, stable)
  assert.equal(first['thread/start params dynamicTools'].type, 'array|null')
  assert.ok(first['thread/start params dynamicTools.[].@function.name'].experimental)
  tool.properties.name.type = 'integer'
  assert.ok(!compareContract(first, read(schema, stable)).ok)
  schema.definitions.ClientRequest.oneOf = []
  assert.ok(read(schema, stable)['thread/start'].missing)
})

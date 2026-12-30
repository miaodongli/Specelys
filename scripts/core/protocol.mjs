// Compare the wire contract actually consumed by SPS, not two complete
// upstream products. @name selects a tagged union branch. [] selects items.
// Order, titles, descriptions and the spelling of local $refs are immaterial.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const who = 'threadId turnId'
const text = 'input.[].@text.type input.[].@text.text'
const completed = [
  'agentMessage.type',
  'agentMessage.phase',
  'agentMessage.text',
  'reasoning.type',
  'reasoning.summary.[]',
  'commandExecution.type',
  'commandExecution.command',
  'commandExecution.exitCode',
  'commandExecution.status',
  'commandExecution.aggregatedOutput',
  'fileChange.type',
]
  .map((x) => 'item.@' + x)
  .join(' ')
const login = '@chatgpt.type @chatgptDeviceCode.type'
export const requests = {
  initialize: [
    'clientInfo.name clientInfo.version clientInfo.title capabilities.experimentalApi',
    'InitializeResponse',
    '',
  ],
  'thread/start': [
    'modelProvider model cwd ephemeral baseInstructions developerInstructions environments isolatedDynamicTools dynamicTools.[].@function.type dynamicTools.[].@function.name dynamicTools.[].@function.description dynamicTools.[].@function.inputSchema',
    'ThreadStartResponse',
    'thread.id modelProvider model cwd isolatedDynamicTools sandbox.@readOnly.type sandbox.@readOnly.networkAccess sandbox.@workspaceWrite.type sandbox.@workspaceWrite.networkAccess',
  ],
  'thread/compact/start': ['threadId', 'ThreadCompactStartResponse', ''],
  'thread/inject_items': ['threadId items.[]', 'ThreadInjectItemsResponse', ''],
  'turn/start': [
    'threadId ' +
      text +
      ' effort collaborationMode.mode collaborationMode.settings.model collaborationMode.settings.reasoning_effort collaborationMode.settings.developer_instructions',
    'TurnStartResponse',
    'turn.id',
  ],
  'turn/steer': ['threadId expectedTurnId ' + text, 'TurnSteerResponse', 'turnId'],
  'turn/interrupt': [who, 'TurnInterruptResponse', ''],
  'model/list': [
    'includeHidden limit cursor',
    'ModelListResponse',
    'nextCursor data.[].model data.[].id data.[].hidden data.[].displayName data.[].isDefault data.[].supportedReasoningEfforts.[].reasoningEffort data.[].defaultReasoningEffort',
  ],
  'config/read': [
    'includeLayers',
    'ConfigReadResponse',
    'config.forced_login_method config.approval_policy',
  ],
  'account/read': ['refreshToken', 'GetAccountResponse', 'account.@chatgpt.type'],
  'account/login/start': [
    login + ' @apiKey.type @apiKey.apiKey',
    'LoginAccountResponse',
    login +
      ' @chatgpt.loginId @chatgpt.authUrl @chatgptDeviceCode.loginId @chatgptDeviceCode.userCode @chatgptDeviceCode.verificationUrl',
  ],
  'account/login/cancel': ['loginId', 'CancelLoginAccountResponse', ''],
  'account/logout': ['', 'LogoutAccountResponse', ''],
}
export const notifications = {
  'turn/started': 'threadId turn.id',
  'thread/tokenUsage/updated':
    'threadId turnId tokenUsage.modelContextWindow tokenUsage.last.inputTokens tokenUsage.last.cachedInputTokens tokenUsage.last.outputTokens tokenUsage.last.totalTokens tokenUsage.total.totalTokens',
  'turn/completed': 'threadId turn.id turn.status turn.error.message',
  'item/started':
    who +
    ' ' +
    ['commandExecution', 'fileChange', 'reasoning', 'webSearch', 'contextCompaction']
      .map((x) => 'item.@' + x + '.type')
      .join(' '),
  'item/completed': who + ' ' + completed,
  'item/agentMessage/delta': who + ' delta',
  'item/reasoning/summaryTextDelta': who + ' delta',
  error: who + ' willRetry error.message',
  'account/login/completed': 'loginId success',
}
export const switches = [
  'memories',
  'external_agent_memory_import',
  'remote_control',
  'daemon_updates',
  'remote_plugin',
  'plugin_discovery_prefetch',
  'multi_agent',
  'multi_agent_v2',
  'remote_models',
  'send_message_to_user_async',
  'goals',
  'default_mode_request_user_input',
  'code_mode',
  'code_mode_only',
  'apps',
  'plugins',
  'standalone_web_search',
  'api_key_model_discovery',
  'image_generation',
  'shell_tool',
  'view_image',
  'shell_snapshot',
  'hooks',
]
const settings = [
  'forced_login_method',
  'cli_auth_credentials_store',
  'analytics.enabled',
  'check_for_update_on_startup',
  'approvals_reviewer',
  'approval_policy',
  'shell_environment_policy.inherit',
  'shell_environment_policy.exclude.[]',
  'allow_login_shell',
  'default_permissions',
  'sandbox_mode',
  'project_doc_max_bytes',
  'windows.allow_mxc',
  'permissions',
  'history.persistence',
  'memories.use_memories',
  'memories.generate_memories',
  'tools.experimental_request_user_input.enabled',
  'agents.enabled',
  'model_provider',
  'model',
  'model_reasoning_summary',
  'model_reasoning_effort',
  'model_catalog_json',
  'model_auto_compact_token_limit',
  'model_auto_compact_token_limit_scope',
  'model_post_turn_compact_threshold_percent',
  'web_search',
  ...switches.map((k) => 'features.' + k),
  ...[
    'name',
    'base_url',
    'wire_api',
    'env_key',
    'requires_openai_auth',
    'supports_websockets',
    'request_max_retries',
    'stream_max_retries',
  ].map((k) => 'model_providers.*.' + k),
].join(' ')
const strings = (x) => [...new Set(x)].sort()
const words = (x) => x.split(/\s+/).filter(Boolean)
function ref(doc, node) {
  if (!node || node === true) return node
  const refs = new Set()
  while (node?.$ref) {
    if (!node.$ref.startsWith('#/') || refs.has(node.$ref)) return undefined
    refs.add(node.$ref)
    node = node.$ref
      .slice(2)
      .split('/')
      .reduce((value, k) => value?.[k.replaceAll('~1', '/').replaceAll('~0', '~')], doc)
  }
  if (node?.allOf?.length === 1 && !node.properties && !node.type) return ref(doc, node.allOf[0])
  return node
}
function variants(doc, node) {
  node = ref(doc, node)
  if (!node) return []
  if (node.anyOf || node.oneOf) return (node.anyOf ?? node.oneOf).flatMap((x) => variants(doc, x))
  return [node]
}
function step(doc, node, key) {
  for (const part of variants(doc, node)) {
    if (key.startsWith('@')) {
      const tag = key.slice(1)
      const t = part.properties?.type
      if (t?.enum?.includes(tag) || t?.const === tag || part.required?.includes(tag)) return part
    } else {
      const next =
        key === '[]' ? part.items : key === '*' ? part.additionalProperties : part.properties?.[key]
      if (next !== undefined) return ref(doc, next)
    }
  }
}
function resolve(doc, node, path) {
  for (const key of path) node = step(doc, node, key)
  return ref(doc, node)
}
function describe(doc, node) {
  const alts = variants(doc, node)
  if (!alts.length) return
  const types = [],
    values = [],
    keys = [],
    required = [],
    limits = []
  for (const s of alts) {
    types.push(...[s.type ?? (s.properties ? 'object' : 'any')].flat())
    if (s.enum) values.push(...s.enum)
    if (s.const !== undefined) values.push(s.const)
    if (s.properties) keys.push(...Object.keys(s.properties))
    if (s.required) required.push(...s.required)
    for (const k of [
      'minItems',
      'maxItems',
      'minLength',
      'maxLength',
      'minimum',
      'maximum',
      'pattern',
      'format',
      'additionalProperties',
    ]) {
      if (s[k] !== undefined && typeof s[k] !== 'object') limits.push(k + '=' + s[k])
    }
  }
  const shape = { type: strings(types).join('|') }
  if (values.length) shape.enum = strings(values)
  if (keys.length) shape.keys = strings(keys)
  if (required.length) shape.required = strings(required)
  if (limits.length) shape.limits = strings(limits)
  return shape
}
function method(doc, category, name) {
  return doc.definitions[category]?.oneOf?.find(
    (x) => x.properties?.method?.enum?.includes(name) || x.properties?.method?.const === name,
  )
}
const named = (doc, key) => doc.definitions[key] ?? doc.definitions.v2?.[key]
export function projectContract({ full, stable, config }) {
  const entries = {}
  function record(name, direction, source, paths, configuration = false) {
    const doc = configuration ? config : full
    const start = source(doc)
    const stableStart = configuration ? null : source(stable)
    const selected = new Set([''])
    for (const path of words(paths)) {
      const parts = path.split('.')
      for (let i = 1; i <= parts.length; i++) selected.add(parts.slice(0, i).join('.'))
    }
    for (const path of [...selected].sort()) {
      const parts = path ? path.split('.') : []
      const id = name + (path ? ' ' + path : '')
      const shape = describe(doc, resolve(doc, start, parts))
      if (!shape) {
        entries[id] = { direction, missing: true }
        continue
      }
      const experimental = !configuration && !resolve(stable, stableStart, parts)
      entries[id] = { direction, ...shape, ...(experimental ? { experimental: true } : {}) }
    }
  }
  function message(category, name, direction, paths) {
    const request = (doc) => method(doc, category, name)
    record(name, direction, request, category.endsWith('Request') ? 'id method' : 'method')
    if (name !== 'initialized')
      record(name + ' params', direction, (doc) => request(doc)?.properties?.params, paths)
  }
  for (const [name, [params, response, fields]] of Object.entries(requests)) {
    message('ClientRequest', name, 'send', params)
    record(name + ' result', 'receive', (doc) => named(doc, response), fields)
  }
  message('ClientNotification', 'initialized', 'send', '')
  for (const [name, fields] of Object.entries(notifications))
    message('ServerNotification', name, 'receive', fields)
  message('ServerRequest', 'item/tool/call', 'receive', who + ' callId namespace tool arguments')
  record(
    'item/tool/call result',
    'send',
    (doc) => named(doc, 'DynamicToolCallResponse'),
    '@contentItems.success @contentItems.contentItems.[].@inputText.type @contentItems.contentItems.[].@inputText.text',
  )
  record('config', 'send', (doc) => doc, settings, true)
  // The named permission map is open in the upstream config schema. Its
  // value type is separately declared; verify the actual restrictions live too.
  record(
    'config profile',
    'send',
    (doc) => named(doc, 'PermissionProfileToml'),
    'filesystem network.enabled',
    true,
  )
  return entries
}
export async function readSchemas(dir, configPath) {
  const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
  const schema = (kind) => read(join(dir, kind, 'codex_app_server_protocol.schemas.json'))
  return {
    full: await schema('full'),
    stable: await schema('stable'),
    config: await read(configPath),
  }
}
const difference = (a = [], b = []) => a.filter((v) => !b.includes(v))
export function compareContract(before, after) {
  const changes = []
  const add = (level, path, reason, detail) => changes.push({ level, path, reason, detail })
  const fail = (path, reason, detail) => add('breaking', path, reason, detail)
  const note = (path, reason, detail) => add('compatible', path, reason, detail)
  for (const [path, a] of Object.entries(before)) {
    const b = after[path]
    if (a.missing) {
      fail(path, '基线未覆盖依赖')
      continue
    }
    if (!b || b.missing) {
      fail(path, '依赖的方法、字段、接口或分支缺失')
      continue
    }
    const send = a.direction === 'send'
    if (a.direction !== b.direction) fail(path, '消息方向改变')
    if (a.type !== b.type) fail(path, '参数或结果类型改变', [a.type, b.type])
    if (!a.experimental && b.experimental) fail(path, '公开接口转为实验接口')
    if (a.experimental && !b.experimental) note(path, '实验标记移除')
    const lost = difference(a.enum, b.enum),
      extended = difference(b.enum, a.enum)
    if (lost.length) fail(path, '枚举值移除', lost)
    if (extended.length) {
      if (!a.enum) fail(path, '新增枚举约束', extended)
      else add(send ? 'compatible' : 'review', path, '枚举扩展', extended)
    }
    if (JSON.stringify(a.limits) !== JSON.stringify(b.limits))
      fail(path, '约束变化', [a.limits, b.limits])
    const newRequired = difference(b.required, a.required)
    if (send && newRequired.length) fail(path, '新增必填参数', newRequired)
    if (!send) {
      const weakened = difference(a.required, b.required).filter((k) =>
        Object.hasOwn(
          before,
          path + (/ (?:params|result)$/.test(path) || !path.includes(' ') ? ' ' : '.') + k,
        ),
      )
      if (weakened.length) fail(path, '必需的返回字段可能缺失', weakened)
    }
    const optional = difference(b.keys, a.keys).filter((k) => !b.required?.includes(k))
    if (optional.length) note(path, '新增可选字段', optional)
    // Selected SPS fields have their own entry. Changes to unrelated upstream
    // APIs and removal of unused optional names do not block a compatible upgrade.
  }
  for (const path of Object.keys(after))
    if (!Object.hasOwn(before, path))
      add(after[path]?.missing ? 'breaking' : 'review', path, 'SPS 新增依赖，需核对基线')
  const blockers = changes.filter((c) => c.level !== 'compatible')
  return {
    ok: !blockers.length,
    checked: Object.keys(before).length,
    experimental: Object.keys(after).filter((k) => after[k]?.experimental),
    changes,
  }
}

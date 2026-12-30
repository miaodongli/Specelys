import { fileURLToPath } from 'node:url'
import { sandbox, vault } from '../platform/index.mjs'
import { bundleRoot, roles, verifyBundled, version, loginConstraint } from '../platform/package.mjs'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'
import {
  PublicError,
  isCustom,
  isProvider,
  isMetered,
  metered,
  presets,
  validEndpoint,
  validModelId,
  validateKey,
} from '../providers.mjs'
import { startChatTransport } from './chat-transport.mjs'
import catalogData from '../models.json' with { type: 'json' }
import manifest from '../../package.json' with { type: 'json' }
import { tokenWindow, trigger } from '../capacity.mjs'

const catalog = fileURLToPath(new URL('../models.json', import.meta.url))
export { PublicError, version }
export const { hasLogin } = vault
export const models = {
  openai: 'gpt-5.4-mini',
  deepseek: 'deepseek-flash',
  ...Object.fromEntries(Object.keys(metered).map((id) => [id, presets(id)[0].id])),
}
const endpoints = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com' }
// SPS reviews use the same pinned Responses endpoint and connection. Do not
// send a copy of a request to a new service if the active one is unsupported.
export function reviewerEndpoint({ provider, key }) {
  if (!Object.hasOwn(endpoints, provider)) return
  const mock = process.env.SPS_TEST_RESPONSES_URL
  if (mock !== undefined)
    return key === 'sps-local-fixture' && /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/v1)?$/.test(mock)
      ? mock
      : undefined
  return endpoints[provider]
}
export const loginError = '请在「设置」中重新登录当前账号，再发送消息。'
const unavailable = 'SPS 内置 Agent 不完整或版本不符，请重新安装完整的 SPS 软件包。'

// Only exact API model IDs. ChatGPT capabilities belong to the signed-in account.
// https://api-docs.deepseek.com/api/create-response/
// https://developers.openai.com/api/docs/models/gpt-5.4-mini
// https://developers.openai.com/api/docs/guides/reasoning
// https://developers.openai.com/api/docs/guides/deployment-checklist
export function apiReasoning(provider, model) {
  const row = catalogData.models.find((item) => item.slug === model)
  if (
    row &&
    provider ===
      (Object.keys(metered).find((p) => model.startsWith(p)) ??
        (model.startsWith('deepseek-') ? 'deepseek' : 'openai'))
  ) {
    return {
      efforts: row.supported_reasoning_levels.map((level) => level.effort),
      ...(row.default_reasoning_level ? { defaultEffort: row.default_reasoning_level } : {}),
    }
  }
  if (provider !== 'openai') return { efforts: [] }
  const base = ['low', 'medium', 'high']
  switch (model) {
    case 'gpt-5.1':
    case 'gpt-5.1-2025-11-13':
      return { efforts: ['none', ...base], defaultEffort: 'none' }
    case 'gpt-5.2':
    case 'gpt-5.2-2025-12-11':
    case 'gpt-5.4':
    case 'gpt-5.4-2026-03-05':
    case 'gpt-5.4-mini-2026-03-17':
    case 'gpt-5.4-nano':
    case 'gpt-5.4-nano-2026-03-17':
      return { efforts: ['none', ...base, 'xhigh'], defaultEffort: 'none' }
    case 'gpt-5.3-codex':
      return { efforts: [...base, 'xhigh'] }
    case 'gpt-5.5':
    case 'gpt-5.5-2026-04-23':
      return { efforts: ['none', ...base, 'xhigh'], defaultEffort: 'medium' }
    case 'gpt-5.6':
    case 'gpt-5.6-sol':
    case 'gpt-5.6-terra':
    case 'gpt-5.6-luna':
    case 'gpt-6-sol':
    case 'gpt-6-luna':
    case 'gpt-6.1-terra':
      return { efforts: ['none', ...base, 'xhigh', 'max'], defaultEffort: 'medium' }
    case 'gpt-6.1-sol':
    case 'gpt-6.3-astra':
      return { efforts: [...base, 'xhigh', 'max'], defaultEffort: 'medium' }
    case 'gpt-6-astra':
    case 'gpt-6.2-astra':
    case 'gpt-6.2-sol':
      return { efforts: [...base, 'xhigh', 'max'] }
    default:
      return { efforts: [] }
  }
}

export function settings({ provider, model, key }) {
  if (provider === 'codex') {
    if (model === undefined || model === '') return { provider }
    if (!validModelId(model)) throw new PublicError('请从当前账号的模型列表选择。')
    return { provider, model }
  }
  if (!isProvider(provider)) throw new PublicError('请选择模型服务。')
  validateKey(key)
  model ||= models[provider]
  if (!validModelId(model)) throw new PublicError('请检查模型名称。')
  if (isMetered(provider) && !presets(provider).some((row) => row.id === model))
    throw new PublicError('请选择该服务支持的按量 API 模型。')
  return { provider, model, key }
}
const connectionError = '连接模型服务失败或响应中断，请检查网络和服务状态。'

// Some rejected requests reach Core as an error object with no HTTP status.
function providerType(text) {
  if (text.length > 65536 || !text.trimStart().startsWith('{')) return
  try {
    const error = JSON.parse(text)?.error
    if (error && typeof error === 'object') return error.type || error.code || 'unknown'
  } catch {}
}

// Core can include provider payloads, local paths and request IDs in its errors.
// Interpret only known status codes and categories, never echo the payload.
export function safeError(error, transportFailure) {
  const detail =
    typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''
  const info = error?.codexErrorInfo
  const network =
    info?.httpConnectionFailed ??
    info?.responseStreamConnectionFailed ??
    info?.responseStreamDisconnected ??
    info?.responseTooManyFailedAttempts
  if (transportFailure === 'connection') return connectionError
  if (transportFailure === 'response') return '模型供应商返回了无法处理的响应。'
  const type = providerType(detail)
  const match =
    !type &&
    /(?:\bHTTP(?:\/[0-9.]+)?|\bstatus(?: code)?|\berror code|API request failed)\s*[:=(]?\s*([45]\d\d)\b|^([45]\d\d)\b/i.exec(
      detail,
    )
  const status = transportFailure ?? network?.httpStatusCode ?? Number(match?.[1] || match?.[2])
  if (Number.isInteger(status) && status >= 400 && status <= 599) {
    const prefix = '模型供应商返回错误（HTTP ' + status + '）。'
    if (status === 401) return prefix + '鉴权失败，请检查登录状态或 API 密钥。'
    if (status === 403) return prefix + '请确认账号和模型访问权限。'
    if (status === 402 || status === 429)
      return prefix + '请检查可用额度或稍后重试，避免请求过于频繁。'
    if ([400, 404, 422].includes(status)) return prefix + '请确认型号和接口支持本次请求。'
    if (status >= 500) return prefix + '服务暂时不可用，请稍后重试。'
    return prefix
  }
  if (type === 'invalid_request_error') return '模型供应商拒绝了请求，请检查模型权限和请求格式。'
  if (
    info === 'unauthorized' ||
    /unauthorized|invalid.api.key|authentication|not.logged.in/i.test(detail)
  )
    return '模型供应商鉴权失败，请检查登录状态或 API 密钥。'
  if (
    (typeof info === 'string' && /limitExceeded$/i.test(info)) ||
    /quota|rate.limit|usage.limit/i.test(detail)
  )
    return '模型供应商额度不足或请求过于频繁。'
  if (
    info === 'modelNotFound' ||
    info === 'badRequest' ||
    /model.not.found|unsupported.model|forbidden/i.test(detail)
  )
    return '模型供应商拒绝了请求，请检查模型权限和接口。'
  if (info === 'serverOverloaded' || info === 'internalServerError')
    return '模型供应商服务异常，请稍后重试。'
  if (type) return '模型供应商返回了错误，请检查模型和接口。'
  if (
    network ||
    /timed.out|timeout|connection|connect|network|dns|sending request|stream disconnected|econn|enotfound/i.test(
      detail,
    )
  )
    return connectionError
  return 'Agent 请求未完成，请检查当前服务、模型及登录状态。'
}

function launch({ provider, model, key, workFd, baseUrl, capacity }, transport) {
  try {
    verifyBundled()
  } catch {
    throw new PublicError(unavailable)
  }
  const mock = process.env.SPS_TEST_RESPONSES_URL
  if (
    mock &&
    (!/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/v1)?$/.test(mock) || key !== 'sps-local-fixture')
  ) {
    throw new PublicError('离线测试实例不接受用户密钥和登录，请使用正式入口。')
  }

  const env = {}
  const config = [
    'model_auto_compact_token_limit=' + trigger(capacity ?? tokenWindow(provider, model)),
    'model_auto_compact_token_limit_scope="total"',
    'model_post_turn_compact_threshold_percent=90',
    'cli_auth_credentials_store="file"',
    'analytics.enabled=false',
    'check_for_update_on_startup=false',
    'approvals_reviewer="user"',
    'approval_policy="never"',
    'shell_environment_policy.inherit="core"',
    'shell_environment_policy.exclude=["SPS_*","CODEX_HOME"]',
    'allow_login_shell=false',
    ...(sandbox.separateTools
      ? [
          'sandbox_mode="read-only"',
          'features.shell_tool=false',
          'features.view_image=false',
          'features.shell_snapshot=false',
          'features.hooks=false',
          'features.apps=false',
          'features.plugins=false',
          'features.code_mode=false',
          'project_doc_max_bytes=0',
          ...(sandbox.appContainer ? ['windows.allow_mxc=false'] : []),
        ]
      : [
          'default_permissions="sps"',
          'permissions.sps.filesystem={":root"="read","/work"="write","/tmp"="write","/private"="deny"}',
          'permissions.sps.network.enabled=false',
        ]),
    'history.persistence="none"',
    'features.memories=false',
    'features.external_agent_memory_import=false',
    'memories.use_memories=false',
    'memories.generate_memories=false',
    'features.remote_control=false',
    'features.daemon_updates=false',
    'features.remote_plugin=false',
    'features.plugin_discovery_prefetch=false',
    'tools.experimental_request_user_input.enabled=false',
    'features.multi_agent=false',
    'features.multi_agent_v2=false',
    'agents.enabled=false',
  ]
  if (provider !== 'codex') {
    // Key passed to this isolated process only. It never appears in argv or on disk.
    const endpoint =
      transport?.url ?? (isCustom(provider) ? validEndpoint(baseUrl) : endpoints[provider])
    if (!endpoint) throw new PublicError('请检查服务地址。')
    env.SPS_PROVIDER_KEY = transport?.token ?? key
    config.push(
      'model_provider="' + provider + '_api"',
      'model="' + model + '"',
      'model_providers.' +
        provider +
        '_api={name="' +
        (isCustom(provider) ? 'Responses API' : provider.toUpperCase() + ' API') +
        '",base_url="' +
        (transport?.url || mock || endpoint) +
        '",wire_api="responses",env_key="SPS_PROVIDER_KEY",requires_openai_auth=false,supports_websockets=false' +
        (transport ? ',request_max_retries=0,stream_max_retries=0' : '') +
        '}',
      provider === 'openai' ? 'model_reasoning_summary="auto"' : 'model_reasoning_summary="none"',
      'features.remote_models=false',
      'features.send_message_to_user_async=false',
      'features.goals=false',
      'features.default_mode_request_user_input=false',
      'features.code_mode=false',
      'features.code_mode_only=false',
      'features.apps=false',
      'features.plugins=false',
      'features.standalone_web_search=false',
      'features.api_key_model_discovery=false',
    )
    const known = apiReasoning(provider, model)
    // Core also matches catalog slugs by prefix. For unknown IDs use a catalog
    // without a matching prefix, so a lookalike never inherits an effort.
    const prefix = catalogData.models.find((entry) => model.startsWith(entry.slug))
    if (transport || (known.efforts.length ? prefix?.slug === model : !prefix)) {
      config.push('model_catalog_json=' + JSON.stringify(sandbox.catalogPath(catalog)))
    } else if (known.defaultEffort) {
      // API defaults can differ from the same model's ChatGPT catalog default.
      config.push('model_reasoning_effort="' + known.defaultEffort + '"')
    }
    if (provider !== 'openai')
      config.push('web_search="disabled"', 'features.image_generation=false')
  } else config.push('model_provider="openai"', 'model_reasoning_summary="auto"')

  return sandbox.spawnIsolated({
    root: bundleRoot,
    roles,
    catalog,
    workFd,
    account: provider === 'codex',
    variables: env,
    diagnostics: Boolean(mock),
    command: [
      '--listen',
      'stdio://',
      '--strict-config',
      ...(provider !== 'codex'
        ? []
        : loginConstraint === 'flag'
          ? ['--forced-login-method', 'chatgpt']
          : ['-c', 'forced_login_method="chatgpt"']),
      ...config.flatMap((c) => ['-c', c]),
    ],
  })
}
export class Runtime extends EventEmitter {
  #pending = new Map()
  #id = 0
  constructor(config) {
    super()
    this.config = config
  }
  async connect() {
    if (isMetered(this.config.provider)) this.transport = await startChatTransport(this.config)
    try {
      this.child = launch(this.config, this.transport)
    } catch (error) {
      this.transport?.close()
      throw error
    }
    const close = () => {
      if (this.dead) return
      this.dead = true
      this.transport?.close()
      for (const p of this.#pending.values()) p.reject(new PublicError(sandbox.stopped))
      this.#pending.clear()
      this.emit('closed')
    }
    this.child.on('error', close).on('exit', close)
    this.child.stdin.on('error', close)
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        this.stop()
        return
      }
      if (msg.method) this.emit('event', msg)
      else {
        const p = this.#pending.get(msg.id)
        if (!p) return
        this.#pending.delete(msg.id)
        if (msg.error) p.reject(new PublicError(safeError(msg.error, this.transport?.failure)))
        else p.resolve(msg.result)
      }
    })
  }
  send(msg) {
    if (!this.dead) this.child.stdin.write(JSON.stringify(msg) + '\n')
  }
  async rpc(method, params) {
    if (this.dead) throw new PublicError(sandbox.stopped)
    const id = ++this.#id
    let timer
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new PublicError('Agent 响应超时，请重试。')), 45000)
        this.#pending.set(id, { resolve, reject })
        this.send({ id, method, params })
      })
    } finally {
      clearTimeout(timer)
      this.#pending.delete(id)
    }
  }
  async start() {
    await this.connect()
    await this.rpc('initialize', {
      clientInfo: { name: 'sps', title: 'Specelys', version: manifest.version },
      capabilities: { experimentalApi: true },
    })
    this.send({ method: 'initialized' })
  }
  stop() {
    this.transport?.close()
    if (!this.child) return
    if (!this.dead) sandbox.terminate(this.child)
  }
}

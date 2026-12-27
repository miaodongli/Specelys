import { createHash } from 'node:crypto'
import { openSync, readSync, closeSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, realpathSync, accessSync, constants } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
} from './providers.mjs'
import { startChatTransport } from './chat-transport.mjs'
import catalogData from './models.json' with { type: 'json' }
import manifest from '../package.json' with { type: 'json' }

const catalog = fileURLToPath(new URL('./models.json', import.meta.url))
const root = fileURLToPath(new URL('../vendor/codex/', import.meta.url))
export const version = '0.180.0'
export { PublicError }
export const models = {
  openai: 'gpt-5.4-mini',
  deepseek: 'deepseek-flash',
  ...Object.fromEntries(Object.keys(metered).map((id) => [id, presets(id)[0].id])),
}
const endpoints = { openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com' }
export const loginError = '请在「设置」中重新登录当前账号，再发送消息。'
const unavailable = 'SPS 内置 Agent 不完整或版本不符，请重新安装完整的 SPS 软件包。'
const stopped = 'SPS 内置 Agent 已退出，请检查 Linux 用户命名空间和 bubblewrap。'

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
export function safeError(detail) {
  if (/401|unauthorized|invalid.api.key|authentication|not.logged.in/i.test(detail))
    return '鉴权失败，请检查当前服务的登录状态或 API 密钥。'
  if (/429|402|quota|rate.limit|usage.limit/i.test(detail)) return '服务额度不足或请求过于频繁。'
  if (/403|forbidden/i.test(detail)) return '服务拒绝访问，请确认账号、地区及模型权限。'
  if (/400|404|422|model.not.found|unsupported.model/i.test(detail))
    return '模型或请求格式不受支持，请检查该服务的接口和模型权限。'
  if (/timed.out|connection|connect|network|dns|stream disconnected/i.test(detail))
    return '模型连接中断，请检查网络或服务状态。'
  return 'Agent 请求未完成，请检查当前服务、模型及登录状态。'
}

function privateHome() {
  const home = process.env.HOME
  if (!home || !isAbsolute(home)) throw new PublicError(loginError)
  const dir = join(home, '.specelys', 'chatgpt')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid() ||
    st.mode & 0o077 ||
    realpathSync(dir) !== dir
  )
    throw new PublicError('请检查 SPS 登录目录的所有者与私密权限。')
  return dir
}
export function hasLogin() {
  const home = process.env.HOME
  if (!home || !isAbsolute(home)) return false
  const st = lstatSync(join(home, '.specelys', 'chatgpt', 'auth.json'), { throwIfNoEntry: false })
  return Boolean(st?.isFile() && st.size)
}

// Verify once per bridge, before running any bundled executable. Manual work is independent.
let verified = false
function verifyPackage() {
  if (verified) return
  try {
    const lock = JSON.parse(
      readFileSync(new URL('../vendor/runtime-lock.json', import.meta.url), 'utf8'),
    )
    const meta = JSON.parse(readFileSync(join(root, 'codex-package.json'), 'utf8'))
    if (lock.version !== version || meta.version !== version || meta.variant !== 'codex-app-server')
      throw Error()
    const buf = Buffer.allocUnsafe(512 * 1024)
    for (const name of [
      'bin/codex-app-server',
      'bin/codex-code-mode-host',
      'bin/codex-exec-server',
      'codex-resources/bwrap',
      'codex-path/rg',
      'codex-package.json',
    ]) {
      const file = join(root, name)
      if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error()
      if (name !== 'codex-package.json') accessSync(file, constants.X_OK)
      const hash = createHash('sha256')
      const fd = openSync(file, 'r')
      try {
        for (;;) {
          const n = readSync(fd, buf)
          if (!n) break
          hash.update(buf.subarray(0, n))
        }
      } finally {
        closeSync(fd)
      }
      if (hash.digest('hex') !== lock.files[name]) throw Error()
    }
    verified = true
  } catch {
    throw new PublicError(unavailable)
  }
}

function launch({ provider, model, key, workFd, masks = [], baseUrl }, transport) {
  verifyPackage()
  const mock = process.env.SPS_TEST_RESPONSES_URL
  if (
    mock &&
    (!/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/v1)?$/.test(mock) || key !== 'sps-local-fixture')
  ) {
    throw new PublicError('离线测试实例不接受用户密钥和登录，请使用正式入口。')
  }
  const env = {
    HOME: '/home/sps',
    CODEX_HOME: '/private',
    PATH: '/opt/runtime/codex-path:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    SHELL: '/bin/bash',
    USER: 'sps',
    LOGNAME: 'sps',
    TMPDIR: '/tmp',
  }
  const config = [
    'cli_auth_credentials_store="file"',
    'analytics.enabled=false',
    'check_for_update_on_startup=false',
    'approvals_reviewer="user"',
    'approval_policy="never"',
    'shell_environment_policy.inherit="core"',
    'shell_environment_policy.exclude=["SPS_*","CODEX_HOME"]',
    'allow_login_shell=false',
    'default_permissions="sps"',
    'permissions.sps.filesystem={":root"="read","/work"="write","/tmp"="write","/private"="deny"}',
    'permissions.sps.network.enabled=false',
    'history.persistence="none"',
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
      config.push('model_catalog_json="/opt/models.json"')
    } else if (known.defaultEffort) {
      // API defaults can differ from the same model's ChatGPT catalog default.
      config.push('model_reasoning_effort="' + known.defaultEffort + '"')
    }
    if (provider !== 'openai')
      config.push('web_search="disabled"', 'features.image_generation=false')
  } else config.push('model_provider="openai"', 'model_reasoning_summary="auto"')
  // Mount only the isolated working copy at /work. Never accept the original project descriptor.
  // Core runs its own restricted command sandbox inside this separate mount/PID namespace.
  const args = [
    '--unshare-all',
    '--share-net',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    root,
    '/opt/runtime',
    '--ro-bind',
    catalog,
    '/opt/models.json',
    '--ro-bind',
    '/usr/bin',
    '/usr/bin',
    '--ro-bind',
    '/usr/lib',
    '/usr/lib',
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--ro-bind-try',
    '/usr/lib64',
    '/usr/lib64',
    ...[
      '/etc/resolv.conf',
      '/etc/hosts',
      '/etc/ssl/certs/ca-certificates.crt',
      '/etc/nsswitch.conf',
      '/etc/ld.so.cache',
      '/etc/os-release',
    ].flatMap((f) => ['--ro-bind-try', f, f]),
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    // fd 3 points to the per-session temporary tree, including for project chats.
    ...(workFd == null ? ['--tmpfs', '/work'] : ['--bind-fd', '3', '/work']),
    ...masks.flatMap(({ local, directory }) =>
      directory
        ? ['--perms', '000', '--tmpfs', '/work/' + local]
        : ['--ro-bind', '/dev/null', '/work/' + local],
    ),
    '--tmpfs',
    '/home/sps',
    ...(provider === 'codex' ? ['--bind', privateHome(), '/private'] : ['--tmpfs', '/private']),
    '--chdir',
    '/work',
    '/opt/runtime/bin/codex-app-server',
    '--listen',
    'stdio://',
    '--strict-config',
    ...(provider === 'codex' ? ['--forced-login-method', 'chatgpt'] : []),
    ...config.flatMap((c) => ['-c', c]),
  ]
  return spawn(join(root, 'codex-resources/bwrap'), args, {
    env,
    stdio: ['pipe', 'pipe', mock ? 'inherit' : 'ignore', ...(workFd == null ? [] : [workFd])],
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
      for (const p of this.#pending.values()) p.reject(new PublicError(stopped))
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
        if (msg.error) p.reject(new PublicError(safeError(msg.error.message)))
        else p.resolve(msg.result)
      }
    })
  }
  send(msg) {
    if (!this.dead) this.child.stdin.write(JSON.stringify(msg) + '\n')
  }
  async rpc(method, params) {
    if (this.dead) throw new PublicError(stopped)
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
    this.child.stdin.end()
    if (!this.dead) this.child.kill('SIGTERM')
  }
}

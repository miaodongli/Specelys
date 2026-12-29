import { randomUUID } from 'node:crypto'
import { vault } from './platform/index.mjs'
import {
  loginError,
  apiReasoning,
  fetchAccountModels,
  candidates,
  cacheChatModels,
  chatCatalog,
} from './codex/index.mjs'
import {
  PublicError,
  isCustom,
  isProvider,
  metered,
  isMetered,
  presets,
  validEndpoint,
  validateKey,
} from './providers.mjs'

const api = {
  openai: 'https://api.openai.com/v1/models',
  deepseek: 'https://api.deepseek.com/models',
}
const storageProblem = '无法读写本机连接，请检查 SPS 目录、文件权限和所有者。'
const stale = '连接已变更，本次操作已取消，请刷新后重试。'
const timeout = '获取模型列表超时，请检查网络后重试。'
const offline = '离线测试仅允许本机回环地址和专用假密钥。'
const error = (message) => new PublicError(message)

async function protectErrors(run) {
  try {
    return await run()
  } catch (e) {
    throw e instanceof PublicError ? e : error(storageProblem)
  }
}

function checkProvider(provider) {
  if (!isProvider(provider)) throw error('请选择有效的模型服务。')
}

function serviceName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!/^[\p{L}\p{M}\p{N} ._:()（）+\-·/&]{1,64}$/u.test(name) || /^sk-/i.test(name))
    throw error('请填写 1 至 64 个字符的服务名称。')
  return name
}

const { loginId } = vault
function read(provider) {
  const record = vault.readSecret(provider)
  if (record === undefined) return
  if (
    record.provider !== provider ||
    typeof record.id !== 'string' ||
    !record.id ||
    !Array.isArray(record.models)
  )
    throw error(storageProblem)
  if (
    provider !== 'codex' &&
    (!vault.supported(record) || typeof record.secret !== 'string' || !record.secret)
  )
    throw error(storageProblem)
  if (
    isCustom(provider) &&
    (validEndpoint(record.baseUrl) !== record.baseUrl || serviceName(record.name) !== record.name)
  )
    throw error(storageProblem)
  return record
}
function commit(provider, previous, next) {
  vault.update(provider, previous, next, () => {
    if (read(provider)?.id !== previous || (provider === 'codex' && loginId() !== next?.id))
      throw error(stale)
  })
}
// Bind a custom credential to its immutable endpoint inside the protected
// payload, so editing a record's public URL cannot redirect the saved key.
function binding(provider, baseUrl) {
  return isMetered(provider)
    ? provider + '\n' + metered[provider] + '\n'
    : isCustom(provider)
      ? provider + '\n' + baseUrl + '\n'
      : ''
}

function decode(record) {
  const data = vault.openSecret(record)
  const prefix = binding(record.provider, record.baseUrl)
  if (!data.startsWith(prefix)) throw error('服务地址与保存的凭据不匹配，请重新添加服务。')
  return validateKey(data.slice(prefix.length))
}

export async function savedCredential(provider) {
  return protectErrors(() => {
    checkProvider(provider)
    if (provider === 'codex') {
      const id = loginId()
      return id ? { id } : undefined
    }
    const row = read(provider)
    if (row)
      return {
        id: row.id,
        key: decode(row),
        ...(isCustom(provider) ? { baseUrl: row.baseUrl } : {}),
      }
  })
}

export async function savedKey(provider) {
  return (await savedCredential(provider))?.key
}

export async function credentialId(provider) {
  return protectErrors(() => {
    checkProvider(provider)
    return provider === 'codex' ? loginId() : read(provider)?.id
  })
}

function subscription() {
  const id = loginId()
  if (id) return chatCatalog(id, read('codex'))
}

function apiCatalog(provider, record) {
  return candidates(
    provider,
    isMetered(provider) ? presets(provider) : record.models,
    record.secret,
    true,
  )
}

// Use the very same capabilities as the picker. No key decryption, Runtime or I/O
// outside the local SPS directory is needed to check an effort selection.
export function modelCapabilities(provider, id = '') {
  try {
    checkProvider(provider)
    let choice
    if (provider === 'codex') {
      choice = subscription()?.models.find((m) => m.id === id)
    } else {
      const record = read(provider)
      if (record) choice = apiCatalog(provider, record).find((m) => m.id === id)
      else return isCustom(provider) ? { efforts: [] } : apiReasoning(provider, id)
    }
    if (!choice) return { efforts: [] }
    return {
      efforts: choice.efforts,
      ...(choice.defaultEffort ? { defaultEffort: choice.defaultEffort } : {}),
      ...(choice.contextWindow ? { contextWindow: choice.contextWindow } : {}),
    }
  } catch (e) {
    throw e instanceof PublicError ? e : error(storageProblem)
  }
}

function endpoint(provider, key, baseUrl) {
  const address = isCustom(provider) ? validEndpoint(baseUrl) + '/models' : api[provider]
  const test = process.env.SPS_TEST_RESPONSES_URL
  if (test === undefined) {
    if (key === 'sps-local-fixture') throw error(offline)
    return address
  }
  const port = /^http:\/\/127\.0\.0\.1:(\d{1,5})(?:\/v1)?$/.exec(test)?.[1]
  if (!port || Number(port) < 1 || Number(port) > 65535 || key !== 'sps-local-fixture')
    throw error(offline)
  return new URL(test).origin + new URL(address).pathname
}

async function apiModels(provider, key, baseUrl) {
  // The three new APIs have no common model-list format. Save a local,
  // versioned list without making a billable inference or contacting a vendor.
  if (isMetered(provider)) {
    if (
      process.env.SPS_TEST_RESPONSES_URL !== undefined
        ? key !== 'sps-local-fixture'
        : key === 'sps-local-fixture'
    )
      throw error(offline)
    return candidates(provider, presets(provider), key)
  }
  const signal = AbortSignal.timeout(10000)
  try {
    const reply = await fetch(endpoint(provider, key, baseUrl), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + key },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal,
    })
    if (!reply.ok) {
      await reply.body?.cancel().catch(() => {})
      if (reply.status === 401 || reply.status === 403)
        throw error('获取模型列表失败，请核对密钥及服务权限。')
      if (reply.status === 429) throw error('模型列表请求过于频繁，请稍后再试。')
      throw error('服务暂时无法提供模型列表，请稍后重试。')
    }
    const chunks = []
    let total = 0
    for await (const chunk of reply.body) {
      total += chunk.length
      if (total > 2 * 1024 * 1024) throw error('模型列表过大，请稍后重试。')
      chunks.push(chunk)
    }
    const rows = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.data
    if (!Array.isArray(rows)) throw error('服务返回了无法识别的模型列表。')
    const models = candidates(provider, rows, key)
    if (!models.length) throw error('没有找到可供选择的对话模型，请检查密钥权限。')
    return models
  } catch (e) {
    if (signal.aborted) throw error(timeout)
    throw e instanceof PublicError ? e : error('获取模型列表失败，请检查网络与服务状态。')
  }
}

// A loopback fixture must never refresh a logged-in provider, even if
// a cached subscription appears in the isolated test home.
async function chatModels() {
  if (process.env.SPS_TEST_RESPONSES_URL !== undefined) throw error(offline)
  return fetchAccountModels()
}

function list(failure) {
  const connections = []
  const chat = subscription()
  if (chat) connections.push(chat)
  let plaintext = false
  const custom = vault.connectionNames().filter(isCustom).sort()
  for (const provider of [...Object.keys(api), ...Object.keys(metered), ...custom]) {
    const row = read(provider)
    if (!row) continue
    plaintext ||= vault.plaintext(row)
    const service = isCustom(provider) ? { name: row.name, baseUrl: row.baseUrl } : {}
    connections.push({ provider, ...service, models: apiCatalog(provider, row) })
  }
  if (failure) {
    const target = connections.find((c) => c.provider === failure.provider)
    if (target) target.error = failure.message
  }
  return { connections, storage: vault.notice(plaintext) }
}

export async function connections(req) {
  return protectErrors(async () => {
    const { action, key } = req ?? {}
    const create = action === 'save' && req.provider === 'custom'
    if (!create && (req?.name !== undefined || req?.baseUrl !== undefined))
      throw error('已保存的服务地址和名称不能修改，请另行添加服务。')
    const provider = create ? 'custom_' + randomUUID().replaceAll('-', '') : req?.provider
    if (key !== undefined && (action !== 'save' || provider === 'codex'))
      throw error('该操作不接受 API 密钥。')
    if (action === 'list') return list()
    checkProvider(provider)
    if (!['save', 'refresh', 'remove'].includes(action)) throw error('无效的连接操作。')
    const previous = read(provider)
    if (create ? previous : isCustom(provider) && !previous) throw error(stale)
    if (provider === 'codex') {
      if (action === 'remove') throw error('请通过 ChatGPT 退出登录。')
      const id = loginId()
      if (!id) throw error(loginError)
      try {
        const startedAt = Date.now()
        const models = await chatModels()
        if (loginId() !== id) throw error(stale)
        const record = cacheChatModels(id, models, startedAt, previous)
        if (!record) throw error('暂时无法确认账号模型目录，已保留本机候选。')
        commit(provider, previous?.id, record)
      } catch (e) {
        return list({
          provider,
          message: e instanceof PublicError ? e.message : 'ChatGPT 模型目录不可用。',
        })
      }
    } else if (action === 'remove') {
      commit(provider, previous?.id, null)
    } else if (action === 'save') {
      validateKey(key)
      const service = {}
      if (isCustom(provider)) {
        const source = create ? req : previous
        service.name = serviceName(source.name)
        service.baseUrl = validEndpoint(source.baseUrl)
        if (service.name.includes(key) || service.baseUrl.includes(key))
          throw error('请勿在服务名称或地址中填写密钥。')
      }
      const storage = vault.storageMode(previous)
      const models = await apiModels(provider, key, service.baseUrl)
      const data = binding(provider, service.baseUrl) + key
      const secret = vault.seal(provider, storage, data)
      commit(provider, previous?.id, {
        provider,
        id: randomUUID(),
        storage,
        secret,
        models,
        ...service,
      })
      if (create) return { ...list(), created: provider }
    } else {
      if (!previous) throw error('请先保存对应服务的 API 密钥。')
      let models
      try {
        models = isMetered(provider)
          ? apiCatalog(provider, previous)
          : await apiModels(provider, decode(previous), previous.baseUrl)
      } catch (e) {
        return list({
          provider,
          message: e instanceof PublicError ? e.message : '未能刷新模型列表。',
        })
      }
      commit(provider, previous.id, { ...previous, models })
    }
    return list()
  })
}

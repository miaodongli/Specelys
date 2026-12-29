// Offline picker data is captured with no network and a fresh account home.
import { createHash } from 'node:crypto'
import { vault } from '../platform/index.mjs'
import { Runtime, PublicError, loginError, apiReasoning, version } from './runtime.mjs'
import { isCustom, validModelId } from '../providers.mjs'

import lock from '../../vendor/runtime-lock.json' with { type: 'json' }
const ttlMs = 300_000 // codex-rs/models-manager/src/manager.rs DEFAULT_MODEL_CACHE_TTL
const snapshot = lock.offlineModels

// Ultra and Persistent change how the agent works. Only expose ordinary
// per-request efforts understood by the SPS session and the selected model.
const selectable = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max'])
function levels(values, suggested) {
  const efforts = Array.isArray(values) ? [...new Set(values.filter((v) => selectable.has(v)))] : []
  return efforts.includes(suggested) ? { efforts, defaultEffort: suggested } : { efforts }
}

function capabilities(provider, id, row, cached) {
  if (provider === 'codex') {
    if (cached) return levels(row.efforts, row.defaultEffort)
    const values = Array.isArray(row.supportedReasoningEfforts)
      ? row.supportedReasoningEfforts.map((v) => v?.reasoningEffort)
      : []
    return levels(values, row.defaultReasoningEffort)
  }
  // OpenAI /v1/models does not describe reasoning levels. DeepSeek /models
  // describes the levels with thinking on and explicitly excludes "none".
  const custom = isCustom(provider)
  const known = custom ? { efforts: [] } : apiReasoning(provider, id)
  if (custom || provider === 'deepseek') {
    if (cached && Array.isArray(row.efforts)) return levels(row.efforts, row.defaultEffort)
    const supported = row.effort?.supported_levels
    if (Array.isArray(supported)) {
      const values = known.efforts.includes('none') ? ['none', ...supported] : supported
      return levels(values, row.effort.default_level ?? known.defaultEffort)
    }
  }
  return levels(known.efforts, known.defaultEffort)
}

// Whitelist picker fields. Never persist or expose provider diagnostics,
// descriptions, full catalog records or instruction templates.
export function candidates(provider, rows, key, cached = false) {
  const chat = provider === 'codex'
  const models = new Map()
  for (const row of rows) {
    const id = chat ? row?.model || row?.id : row?.id
    if (
      !validModelId(id) ||
      row.hidden ||
      models.has(id) ||
      (key && id.includes(key)) ||
      /^sk-/i.test(id)
    )
      continue
    if (
      /(?:^|[-.:_/])(?:embeddings?|audio|speech|tts|whisper|transcribe|realtime|moderation|image|images|sora|dall-e|search|instruct|davinci|babbage|rerank)(?:[-.:_/]|$)/i.test(
        id,
      )
    )
      continue
    const label = chat ? (row.displayName ?? row.name) : provider === 'openai' ? id : row.name
    const name =
      typeof label === 'string' &&
      /^[\p{L}\p{N} ._:()+-]{1,100}$/u.test(label) &&
      !/^sk-/i.test(label) &&
      !(key && label.includes(key))
        ? label
        : id
    const entry = { id, name, ...capabilities(provider, id, row, cached) }
    const contextWindow = row.contextWindow ?? row.context_window ?? row.context_length
    if (Number.isSafeInteger(contextWindow) && contextWindow >= 1024 && contextWindow <= 100000000)
      entry.contextWindow = contextWindow
    if (chat && row.isDefault === true) entry.isDefault = true
    models.set(id, entry)
    if (models.size === 500) break
  }
  return [...models.values()]
}

function offline() {
  return snapshot.map(([id, name, defaultEffort, values, isDefault]) => ({
    id,
    name,
    ...levels(values.split(' '), defaultEffort),
    ...(isDefault ? { isDefault } : {}),
  }))
}

// Read only the SPS runtime's own isolated directory after loginId() checked
// its parent. Never touch a global Codex cache. No fallback on a broken file
// may change the selected account or expose cached login details.
function nativeCatalog() {
  try {
    const raw = vault.readAccountCache('models_cache.json')
    const updatedAt = Date.parse(raw.fetched_at)
    if (
      raw.client_version !== version ||
      typeof raw.identity !== 'string' ||
      !raw.identity ||
      !Array.isArray(raw.models) ||
      !(updatedAt > 0 && updatedAt <= Date.now())
    )
      return
    const visible = raw.models
      .filter((m) => m?.visibility === 'list')
      .sort((a, b) => a.priority - b.priority)
    const models = candidates(
      'codex',
      visible.map((m, i) => ({
        id: m.slug,
        contextWindow: m.context_window,
        name: m.display_name,
        isDefault: i === 0,
        efforts: Array.isArray(m.supported_reasoning_levels)
          ? m.supported_reasoning_levels.map((v) => v?.effort)
          : [],
        defaultEffort: m.default_reasoning_level,
      })),
      null,
      true,
    )
    if (models.length)
      return {
        models,
        updatedAt,
        binding: createHash('sha256').update(raw.identity).digest('hex'),
      }
  } catch {
    // Private, partial, missing and old cache files are all cache misses.
  }
}

// Never infer the native cache's owner from a timestamp alone. Bind a native
// identity only to a newly confirmed list for the current authenticated login.
export function cacheChatModels(id, models, startedAt, previous) {
  const native = nativeCatalog()
  const row = { provider: 'codex', id, models, version, updatedAt: Date.now() }
  const known = previous?.id === id && previous.nativeBinding === native?.binding
  const serialized = JSON.stringify(models)
  if (
    native &&
    (native.updatedAt >= startedAt || known) &&
    JSON.stringify(native.models) === serialized
  ) {
    row.nativeBinding = native.binding
    row.updatedAt = native.updatedAt
  } else if (JSON.stringify(offline()) === serialized) {
    // The runtime itself can fall back to its offline catalog. Leave any
    // prior account-specific catalog intact when the result is ambiguous.
    return
  }
  return row
}

export function chatCatalog(login, record) {
  const same = record?.id === login && (!record.version || record.version === version)
  let models = same ? candidates('codex', record.models, null, true) : []
  let source = models.length ? 'cache' : 'bundled'
  let updatedAt =
    same &&
    Number.isSafeInteger(record.updatedAt) &&
    record.updatedAt > 0 &&
    record.updatedAt <= Date.now()
      ? record.updatedAt
      : 0
  if (same && record.nativeBinding && Date.now() - updatedAt >= ttlMs) {
    const native = nativeCatalog()
    if (native?.binding === record.nativeBinding && native.updatedAt > updatedAt) {
      source = 'native'
      models = native.models
      updatedAt = native.updatedAt
    }
  }
  if (!models.length) {
    models = offline()
    updatedAt = 0
  }
  const selected = source === 'bundled' ? undefined : models.find((m) => m.isDefault)
  const automatic = {
    id: '',
    name: 'ChatGPT 默认',
    ...levels(selected?.efforts, selected?.defaultEffort),
  }
  return {
    provider: 'codex',
    models: [automatic, ...models],
    source,
    ...(updatedAt ? { updatedAt } : {}),
    needsRefresh: !updatedAt || Date.now() - updatedAt >= ttlMs,
  }
}

const error = (message) => new PublicError(message)
const timeout = '获取模型列表超时，请检查网络后重试。'
export async function fetchAccountModels() {
  const runtime = new Runtime({ provider: 'codex' })
  let timer
  try {
    const fetchList = async () => {
      await runtime.start()
      const account = await runtime.rpc('account/read', { refreshToken: false })
      if (account?.account?.type !== 'chatgpt') throw error(loginError)
      const rows = []
      let cursor
      const seen = new Set()
      do {
        if (seen.has(cursor) || seen.size >= 20) throw error('ChatGPT 模型目录分页异常，请重试。')
        seen.add(cursor)
        const page = await runtime.rpc('model/list', { includeHidden: false, limit: 100, cursor })
        if (!Array.isArray(page?.data)) throw error('ChatGPT 模型目录不可用。')
        rows.push(...page.data)
        cursor = page.nextCursor
      } while (cursor && rows.length < 500)
      const models = candidates('codex', rows)
      if (!models.length) throw error('ChatGPT 模型目录为空，请稍后重试。')
      return models
    }
    return await Promise.race([
      fetchList(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(error(timeout)), 15000)
      }),
    ])
  } finally {
    clearTimeout(timer)
    runtime.stop()
  }
}

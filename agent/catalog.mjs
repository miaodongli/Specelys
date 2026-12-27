// 0.180.0, Linux x64. Captured via model/list with an empty HOME and no
// network. This is a picker fallback only and never grants model access.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { apiReasoning, version } from './runtime.mjs'
import { isCustom, validModelId } from './providers.mjs'

const snapshotVersion = '0.180.0'
const ttlMs = 300_000 // codex-rs/models-manager/src/manager.rs DEFAULT_MODEL_CACHE_TTL
const snapshot = [
  ['gpt-6.3-astra', 'GPT-6.3-Astra', 'low', 'low medium high xhigh max ultra persistent', true],
  ['gpt-6.2-sol', 'GPT-6.2-Sol', 'low', 'low medium high xhigh max ultra'],
  ['gpt-6.2-astra', 'GPT-6.2-Astra', 'low', 'low medium high xhigh max ultra'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra', 'low', 'low medium high xhigh max ultra'],
  ['gpt-6.1-sol', 'GPT-6.1-Sol', 'low', 'low medium high xhigh max ultra'],
  ['gpt-6-astra', 'GPT-6-Astra', 'low', 'low medium high xhigh max ultra'],
  ['gpt-6-sol', 'GPT-6-Sol', 'medium', 'low medium high xhigh max ultra'],
  ['gpt-6-luna', 'GPT-6-Luna', 'medium', 'low medium high xhigh max'],
  ['gpt-5.6-sol', 'GPT-5.6-Sol', 'low', 'low medium high xhigh max ultra'],
  ['gpt-5.6-terra', 'GPT-5.6-Terra', 'medium', 'low medium high xhigh max ultra'],
  ['gpt-5.6-luna', 'GPT-5.6-Luna', 'medium', 'low medium high xhigh max'],
  ['gpt-5.5', 'GPT-5.5', 'medium', 'low medium high xhigh'],
]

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
    if (chat && row.isDefault === true) entry.isDefault = true
    models.set(id, entry)
    if (models.size === 500) break
  }
  return [...models.values()]
}

function offline() {
  if (version !== snapshotVersion) return []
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
  let fd
  try {
    const file = join(process.env.HOME, '.specelys', 'chatgpt', 'models_cache.json')
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = fstatSync(fd)
    if (
      !st.isFile() ||
      st.nlink !== 1 ||
      st.uid !== process.getuid() ||
      st.mode & 0o077 ||
      st.size > 8 * 1024 * 1024
    )
      return
    const raw = JSON.parse(readFileSync(fd, 'utf8'))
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
  } finally {
    if (fd !== undefined) closeSync(fd)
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

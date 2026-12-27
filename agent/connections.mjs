import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { Runtime, loginError, apiReasoning } from './runtime.mjs'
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
import { candidates, cacheChatModels, chatCatalog } from './catalog.mjs'

const api = {
  openai: 'https://api.openai.com/v1/models',
  deepseek: 'https://api.deepseek.com/models',
}
const ps = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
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

// Never inherit a Codex home or follow links out of SPS's private Linux directory.
function privateDir(create = false) {
  const home = process.env.HOME
  if (!home || !isAbsolute(home) || realpathSync(home) !== resolve(home))
    throw error(storageProblem)
  let dir = home
  for (const name of ['.specelys', 'connections']) {
    dir = join(dir, name)
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const st = lstatSync(dir, { throwIfNoEntry: false })
    if (!st) return
    if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077)
      throw error(storageProblem)
  }
  return dir
}

// An account switch or auth file replacement invalidates both cache and conversation.
// No tokens or account details are read from the ChatGPT login file.
function loginId() {
  privateDir()
  const dir = join(process.env.HOME, '.specelys', 'chatgpt')
  const parent = lstatSync(dir, { throwIfNoEntry: false })
  if (!parent) return
  if (!parent.isDirectory() || parent.uid !== process.getuid() || parent.mode & 0o077)
    throw error(storageProblem)
  const st = lstatSync(join(dir, 'auth.json'), { bigint: true, throwIfNoEntry: false })
  if (!st?.isFile() || !st.size || st.uid !== BigInt(process.getuid())) return
  return createHash('sha256')
    .update([st.dev, st.ino, st.ctimeNs, st.mtimeNs].join(':'))
    .digest('hex')
}

function read(provider) {
  const dir = privateDir()
  if (!dir) return
  let fd
  try {
    fd = openSync(
      join(dir, provider + '.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const st = fstatSync(fd)
    if (
      !st.isFile() ||
      st.uid !== process.getuid() ||
      st.mode & 0o077 ||
      st.nlink > 1 ||
      st.size > 512 * 1024
    )
      throw error(storageProblem)
    const record = JSON.parse(readFileSync(fd, 'utf8'))
    if (
      record.provider !== provider ||
      typeof record.id !== 'string' ||
      !record.id ||
      !Array.isArray(record.models)
    )
      throw error(storageProblem)
    if (
      provider !== 'codex' &&
      (!['dpapi', 'file'].includes(record.storage) ||
        typeof record.secret !== 'string' ||
        !record.secret)
    )
      throw error(storageProblem)
    if (
      isCustom(provider) &&
      (validEndpoint(record.baseUrl) !== record.baseUrl || serviceName(record.name) !== record.name)
    )
      throw error(storageProblem)
    return record
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// The inherited directory descriptor keeps the advisory lock until close. Only the
// short compare-and-rename transaction is serialized, never the network request.
function commit(provider, previous, next) {
  const dir = privateDir(true)
  const lock = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const result = spawnSync('/usr/bin/flock', ['-w', '3', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', lock],
      timeout: 4000,
    })
    if (result.status !== 0) throw error('等待本机连接写入超时，请重试。')
    if (read(provider)?.id !== previous || (provider === 'codex' && loginId() !== next?.id))
      throw error(stale)
    const dest = join(dir, provider + '.json')
    if (!next) {
      if (previous) unlinkSync(dest)
    } else {
      const temp = join(dir, randomUUID() + '.tmp')
      const fd = openSync(temp, 'wx', 0o600)
      try {
        try {
          writeFileSync(fd, JSON.stringify(next))
          fsyncSync(fd)
        } finally {
          closeSync(fd)
        }
        renameSync(temp, dest)
      } catch (e) {
        unlinkSync(temp)
        throw e
      }
    }
    fsyncSync(lock)
  } finally {
    closeSync(lock)
  }
}

function dpapi(provider, operation, value) {
  // Only fixed operations and validated provider labels enter PowerShell source.
  const script = [
    '$ErrorActionPreference="Stop"',
    'Add-Type -AssemblyName System.Security',
    '$inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$entropy=[Text.Encoding]::UTF8.GetBytes("specelys/v1/' + provider + '")',
    '$result=[Security.Cryptography.ProtectedData]::' +
      operation +
      '($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Write([Convert]::ToBase64String($result))',
  ].join(';')
  const out = spawnSync(
    ps,
    ['-NoProfile', '-NonInteractive', '-NoLogo', '-WindowStyle', 'Hidden', '-Command', script],
    {
      input: value,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
      maxBuffer: 32768,
      env: { PATH: '/usr/bin:/bin', WSL_INTEROP: process.env.WSL_INTEROP },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
  if (out.error?.code === 'ETIMEDOUT') throw error('Windows 用户密钥保护超时，请检查 WSL 互操作。')
  if (out.status !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(out.stdout || ''))
    throw error('无法使用 Windows 当前用户的 DPAPI，请检查 WSL 互操作和登录账户。')
  return out.stdout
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
  const data =
    record.storage === 'dpapi'
      ? Buffer.from(dpapi(record.provider, 'Unprotect', record.secret), 'base64').toString('utf8')
      : record.secret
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

// Use the very same capabilities as the picker. No DPAPI, Runtime or I/O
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
    return choice.defaultEffort
      ? { efforts: choice.efforts, defaultEffort: choice.defaultEffort }
      : { efforts: choice.efforts }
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

async function chatModels() {
  if (process.env.SPS_TEST_RESPONSES_URL !== undefined) throw error(offline)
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

function list(failure) {
  const connections = []
  const chat = subscription()
  if (chat) connections.push(chat)
  let plaintext = false
  const dir = privateDir()
  const custom = dir
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .filter(isCustom)
        .sort()
    : []
  for (const provider of [...Object.keys(api), ...Object.keys(metered), ...custom]) {
    const row = read(provider)
    if (!row) continue
    plaintext ||= row.storage === 'file'
    const service = isCustom(provider) ? { name: row.name, baseUrl: row.baseUrl } : {}
    connections.push({ provider, ...service, models: apiCatalog(provider, row) })
  }
  if (failure) {
    const target = connections.find((c) => c.provider === failure.provider)
    if (target) target.error = failure.message
  }
  const storage = existsSync(ps)
    ? 'API 密钥使用 Windows 当前用户的 DPAPI 加密保存在本机。'
    : '本机无法使用 Windows DPAPI，保存时密钥会以明文写入私有目录（目录 0700，文件 0600）。'
  return {
    connections,
    storage: plaintext && existsSync(ps) ? storage + '已有明文密钥请重新保存以加密。' : storage,
  }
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
      const storage = existsSync(ps) ? 'dpapi' : 'file'
      if (storage === 'file' && previous?.storage === 'dpapi')
        throw error('请先恢复 Windows DPAPI 加密服务。')
      const models = await apiModels(provider, key, service.baseUrl)
      const data = binding(provider, service.baseUrl) + key
      const secret =
        storage === 'dpapi'
          ? dpapi(provider, 'Protect', Buffer.from(data).toString('base64'))
          : data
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

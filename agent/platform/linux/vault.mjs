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
import { PublicError } from '../../errors.mjs'
const ps = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
const storageProblem = '无法读写本机连接，请检查 SPS 目录、文件权限和所有者。'
const error = (message) => new PublicError(message)

// Connection names are storage keys only. The caller checks the provider
// and record structure; even malformed keys may not name another file.
function keyName(provider) {
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(provider))
    throw error(storageProblem)
  return provider + '.json'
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
  if (!st?.isFile() || !st.size || st.nlink !== 1n || st.uid !== BigInt(process.getuid())) return
  return createHash('sha256')
    .update([st.dev, st.ino, st.ctimeNs, st.mtimeNs].join(':'))
    .digest('hex')
}

export function readSecret(provider) {
  const dir = privateDir()
  if (!dir) return
  try {
    return privateJson(join(dir, keyName(provider)), 512 * 1024)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
function privateJson(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (
      !st.isFile() ||
      st.uid !== process.getuid() ||
      st.mode & 0o077 ||
      st.nlink !== 1 ||
      st.size > limit
    )
      throw error(storageProblem)
    return JSON.parse(readFileSync(fd, 'utf8'))
  } finally {
    closeSync(fd)
  }
}
export function connectionNames() {
  const dir = privateDir()
  return dir
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
    : []
}
// The inherited directory descriptor keeps the advisory lock until close. Only the
// short compare-and-rename transaction is serialized, never the network request.
export function update(provider, previous, next, guard) {
  const dir = privateDir(true)
  const lock = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try {
    const result = spawnSync('/usr/bin/flock', ['-w', '3', '3'], {
      stdio: ['ignore', 'ignore', 'ignore', lock],
      timeout: 4000,
    })
    if (result.status !== 0) throw error('等待本机连接写入超时，请重试。')
    guard()
    const dest = join(dir, keyName(provider))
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
  keyName(provider)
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

export { loginId }
export function openSecret(record) {
  if (record.storage === 'dpapi')
    return Buffer.from(dpapi(record.provider, 'Unprotect', record.secret), 'base64').toString(
      'utf8',
    )
  if (record.storage === 'file') return record.secret
  throw error(storageProblem)
}
export const supported = (record) => ['dpapi', 'file'].includes(record.storage)
export const plaintext = (record) => record.storage === 'file'
export function storageMode(previous) {
  const storage = existsSync(ps) ? 'dpapi' : 'file'
  if (storage === 'file' && previous?.storage === 'dpapi')
    throw error('请先恢复 Windows DPAPI 加密服务。')
  return storage
}
export function seal(provider, storage, data) {
  if (storage === 'dpapi') return dpapi(provider, 'Protect', Buffer.from(data).toString('base64'))
  if (storage === 'file') return data
  throw error(storageProblem)
}
export function notice(plaintext) {
  const storage = existsSync(ps)
    ? 'API 密钥使用 Windows 当前用户的 DPAPI 加密保存在本机。'
    : '本机无法使用 Windows DPAPI，保存时密钥会以明文写入私有目录（目录 0700，文件 0600）。'

  return plaintext && existsSync(ps) ? storage + '已有明文密钥请重新保存以加密。' : storage
}
export function readAccountCache(name) {
  return privateJson(join(process.env.HOME, '.specelys', 'chatgpt', name), 8 * 1024 * 1024)
}
export function privateHome() {
  const home = process.env.HOME
  if (!home || !isAbsolute(home)) throw error(storageProblem)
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

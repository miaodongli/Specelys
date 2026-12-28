// Local build/verification shares the runtime pin and hash code with the bridge.
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  openSync,
  fsyncSync,
  closeSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { host } from '../platform/index.mjs'
import { hashFile, layout, verifyRuntime, verifyTree } from '../../agent/platform/package.mjs'

export const root = fileURLToPath(new URL('../..', import.meta.url))
export const vendor = join(root, 'vendor')
export const state = join(root, '.sps-core')
export const repo = 'https://github.com/openai/codex'
export const lockName = 'runtime-lock.json'
export const contractName = 'app-server-contract.json'
export const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
export const pin = (dir = vendor) => json(join(dir, lockName))
export const contract = (dir = vendor) => json(join(dir, contractName))
export const fingerprint = (dir = vendor) => hashFile(join(dir, lockName))
export const sha256 = /^[a-f0-9]{64}$/
export const sha1 = /^[a-f0-9]{40}$/
export function targetVersion(input) {
  if (
    typeof input !== 'string' ||
    !/^(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})\.(?:0|[1-9]\d{0,4})$/.test(input)
  )
    throw Error('请指定三段数字的正式版本号。')
  return input
}
export const assetNames = {
  archive: host.variant + '-package-' + host.target + '.tar.zst',
  generator: 'codex-' + host.target + '.zst',
  config: 'config-schema.json',
}
export function releaseUrl(version, name) {
  return repo + '/releases/download/rust-v' + targetVersion(version) + '/' + name
}
export function licenseSources(commit, rgCommit) {
  if (!sha1.test(commit) || !sha1.test(rgCommit)) throw Error('上游许可来源无效')
  const upstream = 'https://raw.githubusercontent.com/openai/codex/' + commit + '/'
  const rg = 'https://raw.githubusercontent.com/BurntSushi/ripgrep/' + rgCommit + '/'
  return {
    LICENSE: upstream + 'LICENSE',
    NOTICE: upstream + 'NOTICE',
    'bubblewrap-LICENSE': upstream + 'codex-rs/vendor/bubblewrap/COPYING',
    'ripgrep-COPYING': rg + 'COPYING',
    'ripgrep-LICENSE-MIT': rg + 'LICENSE-MIT',
    'ripgrep-UNLICENSE': rg + 'UNLICENSE',
  }
}
export function verifySpec(spec, version, name) {
  if (
    !spec ||
    spec.url !== releaseUrl(version, name) ||
    !Number.isSafeInteger(spec.bytes) ||
    spec.bytes < 1 ||
    spec.bytes > 512 * 1024 * 1024 ||
    !sha256.test(spec.sha256)
  )
    throw Error('官方发行信息缺失或校验信息不完整 ' + name)
}
export function verifyAsset(path, spec) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file?.isFile() || file.size !== spec.bytes || hashFile(path) !== spec.sha256)
    throw Error('发行资产缺失、长度不符或 SHA-256 校验失败 ' + spec.url.split('/').at(-1))
}
export function realDirectory(dir) {
  if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== resolve(dir))
    throw Error('不接受链接或无效目录 ' + dir)
  return dir
}
export function verifyPin(lock) {
  layout(lock)
  const { version, compatibility: checks } = lock
  for (const [role, name] of Object.entries(assetNames))
    verifySpec(role === 'archive' ? lock.archive : checks[role], version, name)
  const commit = lock.licenses?.['ripgrep-COPYING']?.source?.split('/').at(-2)
  const sources = licenseSources(lock.commit, commit)
  if (Object.keys(lock.licenses).length !== Object.keys(sources).length)
    throw Error('许可清单数量不符')
  for (const [name, url] of Object.entries(sources)) {
    const license = lock.licenses[name]
    if (license?.source !== url || !sha256.test(license.sha256))
      throw Error('缺少必要许可或许可来源不符 ' + name)
  }
  if (
    !Array.isArray(lock.offlineModels) ||
    !lock.offlineModels.length ||
    !sha256.test(checks.contractSha256)
  )
    throw Error('缺少离线目录或协议快照')
}
export function verifyVendor(dir = vendor, withRuntime = true) {
  realDirectory(dir)
  for (const file of readdirSync(dir)) {
    if (![lockName, contractName, 'licenses', host.runtime].includes(file))
      throw Error('未登记的发行内容 ' + file)
  }
  for (const name of [lockName, contractName])
    if (!lstatSync(join(dir, name)).isFile()) throw Error('拒绝发行清单链接')
  const lock = pin(dir)
  verifyPin(lock)
  if (hashFile(join(dir, contractName)) !== lock.compatibility.contractSha256)
    throw Error('协议基线校验不一致')
  const snapshot = contract(dir)
  if (!Object.keys(snapshot).length || Object.values(snapshot).some((v) => v.missing))
    throw Error('不完整的协议基线')
  verifyTree(
    join(dir, 'licenses'),
    Object.fromEntries(Object.entries(lock.licenses).map(([k, v]) => [k, v.sha256])),
  )
  if (withRuntime) verifyRuntime(join(dir, host.runtime), lock)
  return lock
}
export function writeJson(path, data) {
  const file = path + '.' + randomUUID() + '.tmp'
  const fd = openSync(file, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(data, null, 2) + '\n')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(file, path)
    const parent = openSync(dirname(path), 'r')
    try {
      fsyncSync(parent)
    } finally {
      closeSync(parent)
    }
  } finally {
    if (existsSync(file)) unlinkSync(file)
  }
}

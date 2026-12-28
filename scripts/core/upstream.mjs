// All trust roots are official GitHub HTTPS endpoints. No git credentials,
// user curl profiles, PATH-selected Codex executables or local model config.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { host, describeProgram } from '../platform/index.mjs'
import { hashFile } from '../../agent/platform/package.mjs'
import {
  assetNames,
  licenseSources,
  realDirectory,
  sha1,
  verifyAsset,
  verifySpec,
  targetVersion,
  vendor,
} from './package.mjs'

const github = 'https://api.github.com/repos/'
function fetchOfficial(url, output, limit = 4 * 1024 * 1024, raw = false) {
  if (
    !/^https:\/\/(?:api\.github\.com\/repos\/|github\.com\/openai\/codex\/releases\/download\/|raw\.githubusercontent\.com\/)/.test(
      url,
    )
  )
    throw Error('拒绝非官方来源')
  try {
    return execFileSync(
      'curl',
      [
        '-q',
        '--fail',
        '--silent',
        '--show-error',
        '--location',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '--connect-timeout',
        '15',
        '--max-time',
        '300',
        '--retry',
        '2',
        ...(raw ? ['-H', 'Accept: application/vnd.github.raw+json'] : []),
        '--max-filesize',
        String(limit),
        ...(output ? ['-o', output] : []),
        url,
      ],
      { encoding: 'utf8', maxBuffer: limit, timeout: 620000, stdio: ['ignore', 'pipe', 'pipe'] },
    )
  } catch (e) {
    throw Error('无法取得官方文件 ' + url + '（curl ' + (e.status ?? '超时') + '），未更改运行时。')
  }
}
const api = (path) => JSON.parse(fetchOfficial(github + path))
export function resolveRelease(version) {
  const tag = version ? 'rust-v' + targetVersion(version) : undefined
  const release = api('openai/codex/releases/' + (tag ? 'tags/' + tag : 'latest'))
  if (
    release.draft ||
    release.prerelease ||
    (tag && release.tag_name !== tag) ||
    !release.tag_name.startsWith('rust-v')
  )
    throw Error('目标不是正式 Codex Release')
  version = targetVersion(release.tag_name.slice(6))
  const commit = api('openai/codex/commits/' + release.tag_name).sha
  if (!sha1.test(commit)) throw Error('无法解析官方标签对应提交')
  const assets = {}
  for (const [role, name] of Object.entries(assetNames)) {
    const rows = release.assets.filter((a) => a.name === name)
    if (rows.length !== 1 || rows[0].state !== 'uploaded' || !rows[0].digest?.startsWith('sha256:'))
      throw Error('发行资产缺失、重复或无官方 SHA-256 ' + name)
    const [row] = rows
    const spec = { url: row.browser_download_url, bytes: row.size, sha256: row.digest.slice(7) }
    verifySpec(spec, version, name)
    assets[role] = spec
  }
  return { version, commit, ...assets }
}
export function acquire(spec, cache, local) {
  if (local) {
    const file = resolve(local)
    verifyAsset(file, spec)
    return file
  }
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  realDirectory(cache)
  const path = join(cache, spec.sha256)
  if (!existsSync(path)) {
    const temp = join(cache, randomUUID() + '.part')
    try {
      fetchOfficial(spec.url, temp, spec.bytes)
      verifyAsset(temp, spec)
      renameSync(temp, path)
    } finally {
      rmSync(temp, { force: true })
    }
  } else verifyAsset(path, spec)
  return path
}
// Some mirrors block raw.githubusercontent.com. The Contents endpoint
// addresses exactly the same repository, commit and path. Never use main.
function licenseBody(source) {
  try {
    return fetchOfficial(source)
  } catch {
    const [, owner, name, commit, ...parts] = new URL(source).pathname.split('/')
    if (!sha1.test(commit)) throw Error('许可没有固定提交')
    const path = owner + '/' + name + '/contents/' + parts.join('/') + '?ref=' + commit
    return fetchOfficial(github + path, undefined, 4 * 1024 * 1024, true)
  }
}
export function collectLicenses(dir, lock, base) {
  const output = describeProgram(join(dir, host.runtime, lock.roles.search))
  const prefix = /^ripgrep \S+ \(rev ([0-9a-f]{7,40})\)/.exec(output)?.[1]
  if (!prefix) throw Error('无法识别内置检索工具的许可版本，请核对上游')
  let rgCommit = base.licenses['ripgrep-COPYING'].source.split('/').at(-2)
  if (!rgCommit.startsWith(prefix)) rgCommit = api('BurntSushi/ripgrep/commits/' + prefix).sha
  if (!rgCommit.startsWith(prefix)) throw Error('检索工具提交与许可不匹配')
  const result = {},
    licenses = join(dir, 'licenses')
  mkdirSync(licenses)
  for (const [key, source] of Object.entries(licenseSources(lock.commit, rgCommit))) {
    // Only reuse a license after verifyVendor checked its content AND
    // the resolved dependency still names the exact same commit and file.
    const bytes =
      base.licenses[key]?.source === source
        ? readFileSync(join(vendor, 'licenses', key), 'utf8')
        : licenseBody(source)
    if (!bytes.trim() || /^\s*</.test(bytes)) throw Error('上游许可内容无效 ' + key)
    const target = join(licenses, key)
    writeFileSync(target, bytes, { flag: 'wx' })
    result[key] = { source, sha256: hashFile(target) }
  }
  return result
}

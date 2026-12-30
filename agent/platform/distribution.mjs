import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import manifest from '../../package.json' with { type: 'json' }
import common from '../../vendor/runtime-lock.json' with { type: 'json' }
import archives from './archives.json' with { type: 'json' }
import { host } from './target.mjs'

export const root = fileURLToPath(new URL('../../package.json', import.meta.url))
// Expand the user's npm prefix once (including Windows 8.3 account names).
// Every runtime entry below this canonical root must still be link-free.
export const app = realpathSync.native(dirname(root))
export function runtimeLock(target = host) {
  if (!target.native) return common
  if (archives.version !== common.version || archives.commit !== common.commit)
    throw Error('各平台 Core 版本或来源不一致，请先同步锁定文件。')
  return { ...common, ...archives[target.id] }
}
export const lock = runtimeLock()
const reinstall =
  '请使用 npm install -g specelys@' + manifest.version + ' --include=optional 重新安装。'
function regular(path) {
  const entry = lstatSync(path)
  if (!entry.isFile() || realpathSync.native(path) !== resolve(path)) throw Error('文件路径不安全')
  return readFileSync(path)
}
const sum = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Resolve only npm's local or hoisted sibling installation. Never search the
// working directory, NODE_PATH, a global fallback or the user's Codex install.
function installedRoot() {
  if (manifest.private === true) return app
  const expected = manifest.spsPlatforms?.[host.id]
  if (manifest.optionalDependencies?.[host.package] !== manifest.version || !expected)
    throw Error('SPS 主包缺少平台版本记录。' + reinstall)
  for (const parent of [join(app, 'node_modules'), dirname(app)]) {
    const dir = join(parent, host.package)
    if (!lstatSync(dir, { throwIfNoEntry: false })) continue
    try {
      const data = regular(join(dir, 'package.json'))
      const pkg = JSON.parse(data)
      if (
        pkg.name !== host.package ||
        pkg.version !== manifest.version ||
        pkg.os?.[0] !== host.os ||
        pkg.cpu?.[0] !== host.cpu ||
        sum(data) !== expected
      )
        throw Error()
      for (const name of [host.backend, ...(host.native ? ['sps-native.node'] : [])]) {
        if (sum(regular(join(dir, 'bin', name))) !== pkg.spsBinaries?.[name]) throw Error()
      }
      if (sum(regular(join(dir, 'vendor/runtime-lock.json'))) !== pkg.spsLock) throw Error()
      return dir
    } catch {
      throw Error('SPS ' + host.id + ' 运行时版本、路径或摘要错误。' + reinstall)
    }
  }
  throw Error('缺少 SPS ' + host.id + ' 运行时，可能跳过了可选依赖。' + reinstall)
}
export const nativeRoot = installedRoot()
export const server = join(nativeRoot, 'bin', host.backend)
export const vendor = join(nativeRoot, 'vendor')

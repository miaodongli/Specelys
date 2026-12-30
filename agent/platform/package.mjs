// Distribution metadata is the only runtime pin. Check each executable
// once per bridge before launch, never trust PATH or a user installation.
import { createHash } from 'node:crypto'
import {
  lstatSync,
  realpathSync,
  readFileSync,
  openSync,
  closeSync,
  readSync,
  accessSync,
  constants,
  readdirSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { lock, vendor } from './distribution.mjs'
import { host } from './target.mjs'

export const bundleRoot = join(vendor, host.runtime)
export const version = lock.version
export const loginConstraint = lock.compatibility.loginConstraint
export const roles = Object.freeze(lock.roles)
const required = [
  'entrypoint',
  'metadata',
  'search',
  'execServer',
  'codeHost',
  ...(host.os === 'darwin' ? [] : ['sandbox']),
  ...(host.os === 'win32' ? ['runner'] : []),
]
export function layout(info) {
  if (!['flag', 'config'].includes(info.compatibility?.loginConstraint))
    throw Error('缺少可核验的登录限制')
  if (
    info.format !== 2 ||
    info.platform !== host.id ||
    info.target !== host.target ||
    info.variant !== host.variant ||
    !/^\d+\.\d+\.\d+$/.test(info.version) ||
    !/^[0-9a-f]{40}$/.test(info.commit)
  )
    throw Error('运行时平台、来源或版本不符')
  const paths = required.map((name) => info.roles?.[name])
  if (
    paths.some(
      (p) => typeof p !== 'string' || !p.split('/').every((c) => /^[A-Za-z0-9][\w.-]*$/.test(c)),
    ) ||
    new Set(paths).size !== required.length ||
    Object.keys(info.roles).length !== required.length ||
    Object.keys(info.files).length !== required.length ||
    paths.some((p) => !/^[0-9a-f]{64}$/.test(info.files[p]))
  )
    throw Error('运行时缺少必要文件或角色')
  return paths
}
export function hashFile(file) {
  if (!lstatSync(file).isFile() || realpathSync(file) !== resolve(file))
    throw Error('校验对象必须是无链接的普通文件')
  const buf = Buffer.allocUnsafe(512 * 1024)
  const hash = createHash('sha256')
  const fd = openSync(file, 'r')
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null)
      if (!n) break
      hash.update(buf.subarray(0, n))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}
export function verifyTree(root, expected, executable = () => false) {
  if (!lstatSync(root).isDirectory() || realpathSync(root) !== resolve(root))
    throw Error('运行时目录无效')
  const seen = new Set()
  function visit(prefix) {
    for (const name of readdirSync(join(root, prefix))) {
      const key = prefix + name
      const path = join(root, key)
      const st = lstatSync(path)
      if (st.isDirectory() && Object.keys(expected).some((entry) => entry.startsWith(key + '/'))) {
        visit(key + '/')
        continue
      }
      if (!Object.hasOwn(expected, key) || !st.isFile() || st.mode & 0o6000)
        throw Error('未登记或不安全的运行时文件 ' + key)
      if (executable(key)) accessSync(path, constants.X_OK)
      if (hashFile(path) !== expected[key]) throw Error('运行时文件校验不符 ' + key)
      seen.add(key)
    }
  }
  visit('')
  for (const key of Object.keys(expected)) if (!seen.has(key)) throw Error('运行时缺少文件 ' + key)
}
export function verifyRuntime(root, info) {
  layout(info)
  verifyTree(root, info.files, (name) => name !== info.roles.metadata)
  const meta = JSON.parse(readFileSync(join(root, info.roles.metadata), 'utf8'))
  if (
    meta.layoutVersion !== 1 ||
    meta.entrypoint !== info.roles.entrypoint ||
    meta.execServer !== info.roles.execServer ||
    meta.version !== info.version ||
    meta.target !== info.target ||
    meta.variant !== info.variant ||
    (host.os === 'linux' && meta.resourcesDir + '/bwrap' !== info.roles.sandbox) ||
    (host.os === 'win32' &&
      (meta.resourcesDir + '/codex-windows-sandbox-setup.exe' !== info.roles.sandbox ||
        meta.resourcesDir + '/codex-command-runner.exe' !== info.roles.runner)) ||
    meta.pathDir + (host.os === 'win32' ? '/rg.exe' : '/rg') !== info.roles.search
  )
    throw Error('运行时元数据与清单不符')
}
let verified = false
export function verifyBundled() {
  if (!verified) {
    verifyRuntime(bundleRoot, lock)
    verified = true
  }
}

// End-to-end developer exercise. The real checkout's vendor directory is
// read only. Each operation goes through the same CLI a maintainer uses.
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { lockMaintenance } from '../platform/index.mjs'
import {
  fingerprint,
  pin,
  root,
  state,
  realDirectory,
  targetVersion,
  verifyVendor,
  writeJson,
} from './package.mjs'

const [original, target, local, ...extra] = process.argv.slice(2)
const from = targetVersion(original),
  to = targetVersion(target)
if (from === to || extra.length || (local && !local.startsWith('--assets=')))
  throw Error('用法：core:rehearse -- 原正式版本 目标正式版本 [--assets=本地版本归档根目录]')
mkdirSync(state, { recursive: true, mode: 0o700 })
const release = lockMaintenance(realDirectory(state))
const before = fingerprint()
const result = { ok: false, from, to, at: new Date().toISOString(), runs: [] }
const temp = mkdtempSync(join(state, 'exercise-'))
function run(action, version) {
  const args = ['scripts/runtime.mjs', action, ...(version ? [version] : []), '--json']
  if (local && ['prepare', 'check'].includes(action))
    args.push('--assets=' + resolve(local.slice(9), version))
  const child = spawnSync(process.execPath, args, {
    cwd: temp,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  let report
  try {
    report = JSON.parse(child.stdout)
  } catch {
    throw Error('维护进程没有完整报告 ' + action)
  }
  result.runs.push(report)
  console.log(
    [action, version, report.ok ? '通过' : '失败', report.current, report.behavior?.tests]
      .filter(Boolean)
      .join(' · '),
  )
  if (child.status !== 0 || !report.ok) throw Error(report.error || action + ' 未完成')
  return report
}
function switchTo(version) {
  run('prepare', version)
  run('verify', version)
  if (run('adopt', version).current !== version) throw Error('采用后版本不符')
}
try {
  verifyVendor()
  for (const entry of [
    'agent',
    'package.json',
    'backend/src',
    'backend/Cargo.toml',
    'bin',
    'web-dist',
    'scripts',
    'tests',
    'vendor',
  ]) {
    const source = join(root, entry)
    cpSync(source, join(temp, entry), { recursive: true, force: false, errorOnExist: true })
  }
  if (pin().version !== from) switchTo(from)
  run('check', to)
  switchTo(to)
  run('verify')
  if (run('rollback').current !== from) throw Error('回退版本不符')
  run('verify')
  if (run('rollback').current !== to) throw Error('恢复目标版本失败')
  run('verify')
  result.ok = fingerprint() === before
  if (!result.ok) throw Error('开发目录在演练期间出现变化')
} catch (e) {
  result.error = e.message
  process.exitCode = 1
  console.error(result.error)
} finally {
  try {
    const name = join(state, 'rehearsal-' + from + '-' + to + '.json')
    writeJson(name, result)
    console.log('报告 ' + name)
    if (dirname(realDirectory(temp)) === state) rmSync(temp, { recursive: true })
  } finally {
    release()
  }
}

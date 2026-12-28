// Explicit developer commands only. Package installation and startup never
// enter this module or fetch a program. All state lives in this checkout.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { host, extract, lockMaintenance } from './platform/index.mjs'
import { prepareCandidate } from './core/candidate.mjs'
import { acquire, resolveRelease } from './core/upstream.mjs'
import {
  contract,
  realDirectory,
  pin,
  state,
  targetVersion,
  vendor,
  verifyVendor,
  writeJson,
} from './core/package.mjs'
import { registry } from './core/transactions.mjs'
import { compareContract } from './core/protocol.mjs'
import { verifyRuntime } from '../agent/platform/package.mjs'

export function formatReport(r) {
  const lines = [
    '# SPS 运行时检查 · ' + r.action,
    '',
    r.ok ? '**通过**' : '**未通过**',
    '',
    '开发目录当前版本 ' + r.current + '，目标 ' + (r.target ?? '当前版本') + '。',
  ]
  if (r.commit) lines.push('上游提交 ' + r.commit)
  if (r.archive)
    lines.push('官方发行资产 [下载地址](' + r.archive.url + ')，SHA-256 为 ' + r.archive.sha256)
  if (r.previous) lines.push('可回退版本 ' + r.previous)
  if (r.flags)
    lines.push('登录限制方式 ' + r.flags.loginConstraint + '，要求严格配置与标准输入输出通道。')
  if (r.diff) {
    const { checked, experimental, changes } = r.diff
    lines.push(
      '',
      '## 协议',
      '检查 ' +
        checked +
        ' 项。实验依赖有 ' +
        [...new Set(experimental.map((s) => s.split('.')[0]))].join('、') +
        '。',
    )
    if (!changes.length) lines.push('未发现依赖差异。')
    for (const { level, path, reason, detail } of changes) {
      lines.push(
        '- ' +
          { breaking: '拒绝', review: '需复核', compatible: '兼容' }[level] +
          ' · ' +
          path +
          ' · ' +
          reason +
          (detail ? ' ' + JSON.stringify(detail) : ''),
      )
    }
  }
  if (r.licenseChanges) lines.push('', '许可文件变化 ' + (r.licenseChanges.join('、') || '无'))
  if (r.offlineModels)
    lines.push(
      '原生离线目录 ' +
        r.offlineModels +
        ' 项，' +
        (r.modelListChanged ? '已变化，需核对可选型号及推理档位。' : '内容一致。'),
    )
  if (r.behavior)
    lines.push(
      '',
      '## 行为',
      '真实 App Server、空账号、仅回环网络、模拟模型，' + r.behavior.tests + ' 项通过。',
      '核对登录方式限制、沙箱配置、模型目录、服务连接、工具往返、历史和隔离。不代表真实推理已验收。',
    )
  if (r.message) lines.push('', r.message)
  if (r.error) lines.push('', '失败原因 ' + r.error)
  return lines.join('\n') + '\n'
}
async function restorePackage(input) {
  const lock = verifyVendor(vendor, false)
  const runtime = join(vendor, host.runtime)
  if (!existsSync(runtime) || input) {
    const archive = acquire(lock.archive, join(state, 'downloads'), input)
    if (!existsSync(runtime)) {
      const temp = mkdtempSync(join(state, 'unpack-'))
      try {
        const target = join(temp, host.runtime)
        await extract(archive, target)
        verifyRuntime(target, lock)
        renameSync(target, runtime)
      } finally {
        if (dirname(realDirectory(temp)) === state) rmSync(temp, { recursive: true })
      }
    }
  }
  verifyVendor()
}
const actions = [
  'status',
  'check',
  'prepare',
  'verify',
  'adopt',
  'rollback',
  'recover',
  'restore',
  'integrity',
]
async function main(args) {
  let [action, ...rest] = args
  const machine = rest.includes('--json')
  const online = rest.includes('--online')
  const local = rest.find((v) => v.startsWith('--assets='))
  rest = rest.filter((v) => !['--json', '--online', local].includes(v))
  const [value] = rest
  if (
    !actions.includes(action) ||
    rest.length > 1 ||
    (online && action !== 'status') ||
    (local && !['check', 'prepare'].includes(action)) ||
    (value && !['restore', 'check', 'prepare', 'verify', 'adopt'].includes(action))
  )
    throw Error('请核对命令参数，见 docs/architecture/core-upgrade.md。')
  const target =
    ['check', 'prepare', 'adopt'].includes(action) || (action === 'verify' && value)
      ? targetVersion(value)
      : undefined
  mkdirSync(state, { recursive: true, mode: 0o700 })
  const unlock = lockMaintenance(realDirectory(state))
  const store = registry()
  const report = { action, at: new Date().toISOString(), current: pin().version, target, ok: false }
  try {
    if (store.needsRecovery() && action !== 'recover')
      throw Error('发现中断的版本切换，请先运行 npm run core:recover。')
    switch (action) {
      case 'status': {
        const lock = verifyVendor()
        Object.assign(report, {
          commit: lock.commit,
          archive: lock.archive,
          previous: store.previous(),
          message: '本机开发目录已核验。没有改动独立安装的 SPS。',
        })
        if (online) {
          const latest = resolveRelease()
          report.latest = latest
          report.message += ' GitHub 最新正式版 ' + latest.version + '。'
        }
        break
      }
      case 'restore':
        await restorePackage(value)
        break
      case 'integrity':
        verifyVendor()
        break
      case 'prepare':
      case 'check': {
        const path = await prepareCandidate(
          target,
          { save: action === 'prepare', local: local ? resolve(local.slice(9)) : undefined },
          report,
        )
        if (path) {
          store.stage(target, path)
          report.message = '候选已隔离，尚未采用。执行 npm run core:verify -- ' + target + '。'
        } else
          report.message =
            '官方资产、许可和协议已核对。未保留候选，行为验收需用 prepare 和 verify。'
        break
      }
      case 'verify':
        store.verify(target, report)
        report.message = target
          ? '候选已通过本机隔离验证。开发者可审核后执行 npm run core:adopt -- ' + target + '。'
          : '当前锁定版已通过本机隔离验证。'
        break
      case 'adopt':
        report.message = store.adopt(target)
        break
      case 'rollback':
        report.message = store.rollback()
        break
      case 'recover':
        report.message = store.recover() ?? '没有未完成的切换。'
        break
    }
    report.current = pin().version
    report.previous = store.previous()
    report.ok = true
  } catch (e) {
    report.error = e.message.split('\n')[0].slice(0, 400)
    process.exitCode = 1
  } finally {
    try {
      const text = formatReport(report)
      const reports = join(state, 'reports')
      mkdirSync(reports, { recursive: true, mode: 0o700 })
      const name = join(realDirectory(reports), action + '-' + (target || report.current))
      writeJson(name + '.json', report)
      writeFileSync(name + '.md', text, { mode: 0o600 })
      console.log(machine ? JSON.stringify(report) : text)
    } finally {
      unlock()
    }
  }
}
main(process.argv.slice(2)).catch((e) => {
  process.exitCode = 1
  console.error(e.message)
})

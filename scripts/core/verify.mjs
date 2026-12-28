import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { host, runProbe } from '../platform/index.mjs'
import { hashFile } from '../../agent/platform/package.mjs'
import { root, state, lockName, verifyVendor, contract, realDirectory } from './package.mjs'
import { compareContract } from './protocol.mjs'

const suites = [
  'library',
  'runtime',
  'payg',
  'privacy',
  'permissions',
  'session',
  'research',
  'research-core',
]
const fixtures = suites.map((name) => 'tests/' + name + '.test.mjs')
const probe = 'scripts/core/offline-probe.mjs'
const gates = [
  'agent',
  'package.json',
  'bin',
  'web-dist',
  'backend/src',
  'backend/Cargo.toml',
  'scripts/runtime.mjs',
  'scripts/core',
  'scripts/platform',
  ...fixtures,
]
export function buildFingerprint() {
  const hash = createHash('sha256')
  function record(name) {
    const path = join(root, name),
      meta = lstatSync(path)
    if (meta.isDirectory()) {
      for (const file of readdirSync(path).sort()) record(name + '/' + file)
    } else if (meta.isFile()) hash.update(name + '\0' + hashFile(path) + '\n')
    else throw Error('拒绝将链接混入验收 ' + name)
  }
  for (const path of gates) record(path)
  return hash.digest('hex')
}
function isolated(dir, tests, action) {
  const temp = mkdtempSync(join(realDirectory(state), 'probe-'))
  try {
    const copy = (name, from = root, to = temp) =>
      cpSync(join(from, name), join(to, name), {
        recursive: true,
        errorOnExist: true,
        force: false,
      })
    for (const f of ['agent', 'package.json', probe]) copy(f)
    const destination = join(temp, 'vendor')
    mkdirSync(destination)
    for (const f of [host.runtime, lockName]) copy(f, dir, destination)
    if (tests) {
      if (
        !existsSync(join(root, 'bin', host.backend)) ||
        !existsSync(join(root, 'web-dist/index.html'))
      )
        throw Error('请先运行 npm run build，再验证候选。')
      for (const f of ['bin', 'web-dist', ...fixtures]) copy(f)
    }
    return action(temp)
  } finally {
    if (dirname(realDirectory(temp)) === state) rmSync(temp, { recursive: true })
  }
}
function offlineModels(temp) {
  try {
    return JSON.parse(runProbe(temp, [probe]))
  } catch (e) {
    throw Error('离线认证或模型目录探测失败。请核对 App Server 初始化、model/list 和账号协议。', {
      cause: e,
    })
  }
}
export function captureModels(dir) {
  return isolated(dir, false, offlineModels)
}
export function verifyBehavior(dir, baseline) {
  const lock = verifyVendor(dir)
  const diff = compareContract(baseline, contract(dir))
  if (!diff.ok) throw Error('候选协议与当前 SPS 不兼容')
  const key = buildFingerprint()
  const behavior = isolated(dir, true, (temp) => {
    const models = offlineModels(temp)
    if (JSON.stringify(lock.offlineModels) !== JSON.stringify(models))
      throw Error('离线目录与当前运行时不一致，必须重新准备候选。')
    let output
    try {
      output = runProbe(temp, ['--test', '--test-reporter=tap', ...fixtures])
    } catch (e) {
      const failed = e.stdout
        ?.split('\n')
        .filter((line) => line.startsWith('not ok'))
        .slice(0, 4)
      throw Error(
        '真实 App Server 隔离回归失败 ' + (failed?.join(' / ') || '请检查隔离环境及测试日志'),
        { cause: e },
      )
    }
    const metric = (name) => Number(new RegExp('^# ' + name + ' (\\d+)$', 'm').exec(output)?.[1])
    const total = metric('tests')
    if (
      !total ||
      metric('pass') !== total ||
      metric('skipped') !== 0 ||
      metric('fail') !== 0 ||
      metric('cancelled') !== 0 ||
      metric('todo') !== 0
    )
      throw Error('隔离回归缺少完整通过证据')
    return {
      tests: total,
      suites,
      models: models.length,
      network: 'loopback',
      credentials: 'empty',
      provider: 'simulated',
      appServer: 'real',
      skipped: 0,
    }
  })
  if (key !== buildFingerprint()) throw Error('验收期间源码或构建产物发生变化，请重新验证。')
  return { behavior, build: key, diff }
}

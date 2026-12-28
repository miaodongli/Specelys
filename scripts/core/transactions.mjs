// Only change a development checkout after deliberate adoption. Both old and
// new pins, contracts, licenses and binaries travel together in one exchange.
import { existsSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { exchange } from '../platform/index.mjs'
import { buildFingerprint, verifyBehavior } from './verify.mjs'
import {
  contract,
  fingerprint,
  json,
  realDirectory,
  state,
  targetVersion,
  vendor,
  verifyVendor,
  writeJson,
} from './package.mjs'

export function registry(current = vendor, home = state) {
  const ticket = (v) => join(home, 'candidate-' + targetVersion(v) + '.json')
  const pending = join(home, 'transaction.json')
  const previous = join(home, 'previous.json')
  function location(slot) {
    if (!/^stage-[A-Za-z0-9]{6}$/.test(slot)) throw Error('候选位置无效')
    return realDirectory(join(realDirectory(join(home, slot)), 'vendor'))
  }
  function confirm(dir, digest, version) {
    if (fingerprint(dir) !== digest || verifyVendor(dir).version !== version)
      throw Error('运行时已变化，拒绝覆盖，请重新核对。')
  }
  function candidate(v, { recheck = false } = {}) {
    if (!existsSync(ticket(v))) throw Error('尚未准备该候选，请先运行 core:prepare。')
    const t = json(ticket(v))
    if (t.to !== v) throw Error('候选标签与目标不符')
    // Revoke before checking either tree or starting the probe. A failed
    // recheck or a killed verifier must never leave an old approval usable.
    if (recheck && Object.hasOwn(t, 'verified')) {
      delete t.verified
      writeJson(ticket(v), t)
    }
    confirm(current, t.before, t.from)
    confirm(location(t.slot), t.after, t.to)
    return t
  }
  function stage(v, path) {
    const slot = basename(path)
    const dir = location(slot)
    if (path !== join(home, slot) || verifyVendor(dir).version !== v)
      throw Error('候选版本或隔离目录不匹配')
    const t = {
      slot,
      from: verifyVendor(current).version,
      before: fingerprint(current),
      to: v,
      after: fingerprint(dir),
    }
    writeJson(ticket(v), t)
    return t
  }
  function verify(v, report) {
    const item = v ? candidate(v, { recheck: true }) : null
    const where = item ? location(item.slot) : current
    const result = verifyBehavior(where, contract(current))
    if (item) {
      confirm(where, item.after, v)
      writeJson(ticket(v), {
        ...item,
        verified: { build: result.build, at: new Date().toISOString(), ...result.behavior },
      })
    }
    Object.assign(report, result)
  }
  function recover() {
    if (!existsSync(pending)) return
    const t = json(pending)
    const dir = location(t.slot)
    const active = fingerprint(current)
    if (active === t.before) {
      confirm(current, t.before, t.from)
      confirm(dir, t.after, t.to)
      unlinkSync(pending)
      return '未切换，保留原版'
    }
    if (active !== t.after) throw Error('未能确认中断时的版本，两个目录均保留。')
    confirm(current, t.after, t.to)
    confirm(dir, t.before, t.from)
    writeJson(previous, { slot: t.slot, from: t.to, to: t.from, before: t.after, after: t.before })
    if (t.action === 'adopt' && existsSync(ticket(t.to))) unlinkSync(ticket(t.to))
    unlinkSync(pending)
    return '切换已完成，已核验旧版回退目录'
  }
  function swap(t, action, checkpoint = () => {}) {
    if (existsSync(pending)) throw Error('存在未核对的切换，请先运行 core:recover。')
    if (t.from === t.to || t.before === t.after) throw Error('当前已是目标版本，无需切换。')
    const other = location(t.slot)
    confirm(current, t.before, t.from)
    confirm(other, t.after, t.to)
    writeJson(pending, { ...t, action })
    checkpoint('prepared')
    exchange(current, other)
    checkpoint('exchanged')
    return recover()
  }
  function adopt(v, checkpoint) {
    const t = candidate(v)
    if (!t.verified?.tests || t.verified.build !== buildFingerprint())
      throw Error('缺少匹配当前源码和构建的验收记录，请重新运行 core:verify -- ' + v)
    return swap(t, 'adopt', checkpoint)
  }
  function rollback(checkpoint) {
    if (!existsSync(previous)) throw Error('没有受管理的上一版本。')
    return swap(json(previous), 'rollback', checkpoint)
  }
  return {
    stage,
    verify,
    recover,
    adopt,
    rollback,
    needsRecovery: () => existsSync(pending),
    previous: () => (existsSync(previous) ? json(previous).to : undefined),
  }
}

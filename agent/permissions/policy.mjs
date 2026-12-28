import { randomUUID } from 'node:crypto'
import { digest } from '../research/records.mjs'
import { summaryForReview } from './review.mjs'

export function fault(code) {
  return Object.assign(new Error(code), { code })
}
export const scopeKey = (a) =>
  digest([
    a.kind,
    a.plugin,
    a.generation,
    a.document,
    a.resource,
    a.operation,
    a.digest,
    a.permissions,
    a.scope,
    a.fields,
    a.overwrites,
    a.origin,
  ])
// Only host-derived descriptions enter here. Default deny, including an
// unrecognised mode. Refusals and immutable rules precede every stored grant.
export function decision(mode, a) {
  if (!['restricted', 'auto', 'autonomous'].includes(mode)) return 'deny'
  switch (a.kind) {
    case 'read':
      return 'allow'
    case 'source':
    case 'external':
    case 'manage':
    case 'overwrite':
    case 'publish':
      return 'ask'
    case 'install':
      if (!a.trusted) return 'ask'
      break
    case 'derived':
    case 'input':
    case 'edit':
    case 'compute':
    case 'write':
    case 'output':
      break
    default:
      return 'deny'
  }
  if (mode === 'restricted') return 'ask'
  if (mode === 'auto' || ['derived', 'output', 'install'].includes(a.kind)) return 'review'
  return 'allow'
}
export class Authority {
  constructor({ ctx, store, ask, judge, signal, prompts, notify = () => {}, expire = () => {} }) {
    Object.assign(this, { ctx, store, ask, judge, signal, prompts, notify, expire })
    this.task = randomUUID()
    this.grants = new Set()
    this.denied = new Set()
    this.queue = new Map()
    this.mode = store.mode(ctx)
    this.revision = 0
    this.expiry = Infinity
  }
  check() {
    if (this.signal.aborted) throw fault('cancelled')
    if (this.expiry <= Date.now() || this.store.mode(this.ctx) !== this.mode)
      throw fault('permission_expired')
  }
  observeExpiry(value) {
    if (value && value < this.expiry) {
      this.expiry = value
      this.expire(value)
    }
  }
  record(a, result, source = 'host') {
    this.store.record(this.ctx, a, result, source, this.task)
  }
  steer() {
    this.revision++
    this.grants.clear()
  }
  async require(action) {
    const key = scopeKey(action)
    const revision = this.revision
    // Concurrent calls in a batch may share a task grant, never a one-shot.
    const prior = this.queue.get(key)
    const step = (prior ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.decide(action, key, revision))
    this.queue.set(key, step)
    try {
      await step
    } finally {
      if (this.queue.get(key) === step) this.queue.delete(key)
    }
  }
  async decide(a, key, revision) {
    this.check()
    const check = () => {
      this.check()
      if (revision !== this.revision) throw fault('stale')
      a.verify?.()
    }
    check()
    let action = decision(this.mode, a)
    if (action === 'deny' || this.denied.has(key)) throw fault('permission_denied')
    if (this.grants.has(key)) return
    const canRemember =
      (!['edit', 'compute', 'input'].includes(a.kind) || !!a.document) &&
      !!this.ctx.research?.audience &&
      !!this.ctx.projectId &&
      ['source', 'external', 'input', 'install', 'edit', 'compute'].includes(a.kind)
    if (canRemember) {
      const grant = this.store.find(this.ctx, key)
      if (grant) {
        this.observeExpiry(grant.expires)
        if (a.kind === 'install') {
          // Trust in the checked bytes does not imply a new instruction to install them.
          a = { ...a, trusted: true }
          action = decision(this.mode, a)
        } else {
          this.record(a, 'allow', 'grant')
          return
        }
      }
    }
    const one = ['manage', 'install', 'overwrite', 'output', 'write', 'publish'].includes(a.kind)
    let source = 'policy',
      answer = action
    if (action === 'review') {
      source = 'reviewer'
      this.notify('正在审核本次操作')
      this.record(a, 'requested', source)
      const packet = summaryForReview(this.prompts, a)
      try {
        answer = packet ? await this.judge(packet) : 'ask'
      } catch {
        answer = 'ask'
      }
      if (!['allow', 'deny'].includes(answer)) answer = 'ask'
      check()
      this.record(a, answer, source)
    }
    if (answer === 'ask') {
      source = 'human'
      const choices = [
        'once',
        ...(!one ? ['task'] : []),
        ...(canRemember ? ['project', 'always'] : []),
      ]
      answer = await this.ask({
        label: a.label,
        kind: a.kind,
        target: a.target ?? a.plugin,
        plugin: a.plugin,
        effect: a.effect,
        scope: a.scope,
        permissions: a.permissions,
        digest: ['install', 'manage'].includes(a.kind) ? a.digest : undefined,
        displayName: a.displayName,
        version: a.version,
        origin: a.origin,
        choices,
        review: action === 'review',
      })
      check()
      if (!choices.includes(answer)) answer = 'deny'
      if (answer === 'project' || answer === 'always') {
        this.observeExpiry(this.store.grant(this.ctx, key, a, answer).expires)
      }
    }
    if (action !== 'review' || source === 'human') this.record(a, answer, source)
    if (answer === 'deny') {
      this.denied.add(key)
      throw fault('permission_denied')
    }
    if (answer === 'task' || (answer === 'allow' && !one)) this.grants.add(key)
  }
}

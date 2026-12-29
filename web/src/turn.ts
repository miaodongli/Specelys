import { closeSession } from './session.ts'

export const thinkingLabels = ['正在思考', '我在思考', '让我仔细想想', '思考中']
export function nextThinking(last: string, random = Math.random) {
  const options = thinkingLabels.filter((t) => t !== last)
  return options[Math.floor(random() * options.length)]
}

// Owned by one conversation even when another conversation is visible.
// Changes to the selected view never abort or redirect an in-flight operation.
export class Turn {
  approvals = new Map<
    string,
    { message: import('./session').Approval; resolve: (result?: object) => void }
  >()
  locks = new Map<string, () => void>()
  running = 0
  // Last verified window count belongs to this conversation. Never persist it as history.
  windowMeter: import('./context').WindowMeterCache = {}
  usage?: import('./context').ContextUsage
  get compactCancelled() {
    return this.usage?.phase === 'cancelled'
  }
  completed = false
  release(id: string) {
    this.locks.get(id)?.()
    this.locks.delete(id)
    this.approvals.get(id)?.resolve()
    this.approvals.delete(id)
  }
  clearPrompts() {
    for (const id of this.approvals.keys()) this.release(id)
    for (const id of this.locks.keys()) this.release(id)
    this.running = 0
  }
  readonly id: string
  projectId: string
  request?: AbortController
  supplement?: AbortController
  session?: string
  attempt?: string
  idle?: { expires: number; timer: number }
  inUse = new Set<string>()
  events: string[] = []
  draft = ''
  queued: string[] = []
  partial = ''
  summary = ''
  progress = ''
  preparing = false
  error = ''
  constructor(id: string, project: string) {
    this.id = id
    this.projectId = project
  }
  record(text: string) {
    this.events = [text, ...this.events].slice(0, 60)
  }
  clearTimer() {
    if (this.idle) window.clearTimeout(this.idle.timer)
    this.idle = undefined
  }
  disconnect() {
    this.clearTimer()
    if (this.session) closeSession(this.session)
    this.session = undefined
    this.supplement?.abort()
    this.supplement = undefined
  }
  finish() {
    this.attempt = undefined
    this.clearPrompts()
    this.partial = ''
    this.summary = ''
    this.progress = ''
    this.preparing = false
    this.inUse.clear()
    this.supplement?.abort()
    this.supplement = undefined
    this.request = undefined
  }
  cancel() {
    if (this.usage && ['pending', 'compacting'].includes(this.usage.phase))
      this.usage = { ...this.usage, phase: 'cancelled' }
    this.clearPrompts()
    this.queued = []
    this.supplement?.abort()
    this.request?.abort()
  }
}

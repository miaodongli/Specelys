import { closeSession } from './session.ts'

export const thinkingLabels = ['正在思考', '我在思考', '让我仔细想想', '思考中']
export function nextThinking(last: string, random = Math.random) {
  const options = thinkingLabels.filter((t) => t !== last)
  return options[Math.floor(random() * options.length)]
}

// Owned by one conversation even when another conversation is visible.
// Changes to the selected view never abort or redirect an in-flight operation.
export class Turn {
  readonly id: string
  projectId: string
  request?: AbortController
  supplement?: AbortController
  session?: string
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
    this.queued = []
    this.supplement?.abort()
    this.request?.abort()
  }
}

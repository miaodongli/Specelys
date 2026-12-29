// No dependency on chat, activity logs or the Agent transport. Binary copies
// travel only over the specific iframe's MessagePort and local recovery endpoints.
import type { Desk, Slot } from './desk'
import type { WorkbenchScope } from './session'

type Format = 'draft/1' | 'native'
type Meta = {
  id: string
  scope: WorkbenchScope
  plugin: string
  generation: string
  format: Format
  extension: string
  version: number
  origin: boolean
  position: number
  width: number
  expanded: boolean
  selected: boolean
  view?: Slot['view']
}
export type Copy = {
  meta: Meta
  revision: string
  sequence: number
  savedAt: number
  size: number
  package: string
}
export type Copies = { versions: Copy[]; damaged: boolean }
export type Inventory = { items: Copies[]; damaged: number }

async function send(path: string, payload?: object, signal?: AbortSignal) {
  const form = payload instanceof FormData
  const res = await fetch('/api/drafts' + path, {
    method: payload ? 'POST' : 'GET',
    headers: {
      'X-SPS': 'workbench',
      ...(form || !payload ? {} : { 'Content-Type': 'application/json' }),
    },
    body: form ? payload : JSON.stringify(payload),
    cache: 'no-store',
    credentials: 'omit',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  if (!res.ok) {
    const message = await res.json().catch(() => ({}))
    throw Error(message?.error || '草稿操作失败，请检查空间并手动保存。')
  }
  return res
}
export async function inventory(): Promise<Inventory> {
  return (await send('')).json()
}
const lookup = (entry: Copy, generation = entry.meta.generation) => ({
  id: entry.meta.id,
  plugin: entry.meta.plugin,
  scope: entry.meta.scope,
  generation,
  revision: entry.revision,
})
export async function discard(entry: Copy) {
  await send('/remove', lookup(entry))
}
export async function loadCopy(entry: Copy, generation: string) {
  const blob = await (await send('/read', lookup(entry, generation))).blob()
  if (!blob.size || blob.size !== entry.size) throw Error('草稿传输不完整。')
  return blob
}
type Reply = { ok: boolean; version: number; output?: Blob; name?: string }
type Pending = { call: string; document: string; finish: (data?: Reply) => void }

export class DraftGuard {
  private id: string = crypto.randomUUID()
  private readonly desk: Desk
  private readonly slot: Slot
  private format?: Format
  private pending?: Pending
  private processing?: Promise<void>
  private first?: number
  private timer?: number
  private stopped = false
  private restoring = false
  private blocked = false
  private attempts = 0
  private written = ''
  private scheduled = ''
  private copy?: Copy
  // A legacy open returns a clean file. The host retains a dirty recovery
  // overlay until the guest acknowledges a real save of an identical revision.
  restored = false
  status = ''
  warning = false
  get current() {
    return this.copy
  }
  get busy() {
    return this.restoring
  }
  get supported() {
    return !!this.format
  }
  get takingSnapshot() {
    return !!this.pending && !this.restoring
  }
  constructor(desk: Desk, slot: Slot) {
    this.desk = desk
    this.slot = slot
  }
  ready(features: unknown) {
    const { permissions, operations } = this.slot.manifest
    if (!permissions.includes('input') || !permissions.includes('output')) return
    if (Array.isArray(features) && features.includes('draft/1')) this.format = 'draft/1'
    // Legacy pure, GUI-only blob round-trip. No disk/worker capability is
    // supplied in this private call, and saved() is never sent for a backup.
    else if (
      !permissions.includes('compute') &&
      ['save', 'open'].every((name) =>
        operations.some(
          (o) =>
            o.id === name &&
            o.mode === name &&
            o.input &&
            typeof o.input === 'object' &&
            (!('required' in o.input) ||
              (Array.isArray(o.input.required) && !o.input.required.length)),
        ),
      )
    )
      this.format = 'native'
  }
  private post(message: object) {
    this.slot.port?.postMessage({ ...message, instance: this.slot.instance })
  }
  receive(m: { call: string; document: string; type: string; result: Reply }) {
    const p = this.pending
    if (
      p &&
      p.call === m.call &&
      m.document === p.document &&
      p.document === this.slot.document &&
      m.type === (this.format === 'native' ? 'reply' : 'draftReply')
    ) {
      p.finish(m.result)
      return true
    }
    return false
  }
  private exchange(data?: Blob, ext = 'draft') {
    if (this.pending || this.slot.closed || this.stopped || !this.format)
      throw Error('当前插件没有可用的恢复接口。')
    const { document, snapshot } = this.slot
    const call = crypto.randomUUID()
    return new Promise<Reply>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.post({ type: 'cancel', call })
        finish()
      }, 20000)
      const finish = (result?: Reply) => {
        clearTimeout(timer)
        this.pending = undefined
        if (
          !result?.ok ||
          result.version !== this.slot.snapshot.version ||
          this.slot.document !== document
        )
          reject(Error('工程已变更或插件暂时无法提供有效副本。'))
        else resolve(result)
      }
      this.pending = { call, document, finish }
      try {
        if (this.format === 'native') {
          this.post({
            type: 'execute',
            document,
            call,
            operation: data ? 'open' : 'save',
            params: {},
            actor: 'human',
            files: data ? [new File([data], '恢复副本.' + ext)] : [],
          })
        } else
          this.post({
            type: 'draft',
            document,
            call,
            action: data ? 'restore' : 'capture',
            version: snapshot.version,
            data,
          })
      } catch {
        finish()
      }
    })
  }
  private layout() {
    const s = this.slot
    const pane = this.desk.pane(s.project)
    return {
      width: Math.round(pane.width),
      expanded: pane.expanded,
      selected: this.desk.current(s.project) === s,
      position: this.desk.visible(s.project).indexOf(s),
      view: s.view,
    }
  }
  private key() {
    return JSON.stringify([this.slot.document, this.slot.snapshot.version, this.layout()])
  }
  private label(value: string, warning = false) {
    if (this.status === value && this.warning === warning) return
    this.status = value
    this.warning = warning
    this.desk.rerender()
  }
  private time() {
    return this.copy
      ? new Date(this.copy.savedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : ''
  }
  private protected() {
    this.label((this.restored ? '已恢复 · ' : '本机草稿 · ') + this.time())
  }
  touch() {
    const s = this.slot
    if (!s.loaded || s.closed || this.stopped || this.restoring || this.blocked) return
    if (!s.snapshot.dirty) {
      if (!this.copy) this.label('')
      return
    }
    if (!this.format) {
      this.label('不支持恢复 · 请手动保存', true)
      return
    }
    const key = this.key()
    if (this.scheduled === key) return
    if (key === this.written && !this.processing) {
      this.scheduled = ''
      clearTimeout(this.timer)
      this.first = undefined
      if (this.copy) this.protected()
      return
    }
    this.attempts = 0
    this.scheduled = key
    this.label('草稿待写入' + (this.copy ? ' · 上次 ' + this.time() : ''))
    const now = Date.now()
    this.first ??= now
    clearTimeout(this.timer)
    this.timer = window.setTimeout(
      () => this.queue(),
      Math.max(0, Math.min(480, this.first + 3000 - now)),
    )
  }
  private queue() {
    const s = this.slot
    if (this.stopped || this.blocked || s.closed || !this.scheduled) return
    if (this.processing || s.switching || s.running.size || s.jobs.size || s.saved) {
      this.timer = window.setTimeout(() => this.queue(), 180)
      return
    }
    this.first = undefined
    if (!s.snapshot.dirty) {
      this.scheduled = ''
      return
    }
    const key = this.scheduled
    this.processing = this.capture(key)
      .catch(() => {
        if (this.stopped || this.scheduled !== key) return
        if (++this.attempts < 3) {
          this.timer = window.setTimeout(() => this.queue(), 1000 * this.attempts)
        } else {
          const at = this.copy ? ' · 上次 ' + this.time() : ''
          this.label('草稿未更新' + at + '，请手动保存', true)
        }
      })
      .finally(() => {
        this.processing = undefined
      })
  }
  private async capture(key: string) {
    const s = this.slot
    const version = s.snapshot.version
    const reply = await this.exchange()
    const blob = reply.output
    if (this.stopped || !s.snapshot.dirty || version !== s.snapshot.version || key !== this.key()) {
      if (!this.stopped) {
        this.scheduled = ''
        this.touch()
      }
      return
    }
    if (
      !(blob instanceof Blob) ||
      !blob.size ||
      blob.size > 128 * 1024 * 1024 ||
      version !== reply.version
    )
      throw Error()
    const ext =
      this.format === 'native' ? reply.name?.match(/\.([A-Za-z0-9_-]{1,30})$/)?.[1] : 'draft'
    if (!ext) throw Error()
    const meta: Meta = {
      ...this.layout(),
      id: this.id,
      version,
      scope: s.scope,
      plugin: s.plugin.id,
      generation: s.plugin.generation!,
      format: this.format!,
      extension: ext,
      origin: !!s.hasInput || !!s.reference || !!this.copy?.meta.origin,
    }
    const form = new FormData()
    form.append('request', JSON.stringify({ meta, expected: this.copy?.revision }))
    form.append('file', blob, 'copy')
    const copy: Copy = await (await send('/put', form)).json()
    this.copy = copy
    this.written = key
    if (!this.stopped && key === this.key() && this.scheduled === key) {
      this.scheduled = ''
      this.protected()
    }
  }
  async restore(entry: Copy, bytes: Blob, asNew = false) {
    const s = this.slot
    if (
      this.copy ||
      s.snapshot.dirty ||
      s.running.size ||
      entry.meta.format !== this.format ||
      s.plugin.digest !== entry.package ||
      s.plugin.id !== entry.meta.plugin ||
      s.scope.kind !== entry.meta.scope.kind ||
      s.scope.id !== entry.meta.scope.id
    )
      throw Error('当前工程或插件与恢复副本不一致。')
    this.restoring = true
    s.switching = true
    try {
      await this.exchange(bytes, entry.meta.extension)
      this.restored = true
      s.snapshot.dirty = true
      s.hasInput = entry.meta.origin
      if (s.views && entry.meta.view) {
        s.view = entry.meta.view
        this.post({ type: 'restoreView', document: s.document, view: s.view })
      }
      if (!asNew) {
        this.copy = entry
        this.id = entry.meta.id
        this.written = this.key()
        this.protected()
      }
    } finally {
      s.switching = false
      this.restoring = false
      if (this.restored) this.touch()
    }
  }
  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.pending?.finish()
  }
  // Drain an in-flight atomic write before clearing. The server also performs
  // compare-and-delete so no stale client can remove a newer recovery point.
  async clear(version: number, reset = true) {
    if (this.stopped || this.slot.snapshot.version !== version) return false
    this.blocked = true
    clearTimeout(this.timer)
    this.scheduled = ''
    try {
      await this.processing
      if (this.slot.snapshot.version !== version) return false
      if (this.copy) await discard(this.copy)
      this.copy = undefined
      this.written = ''
      this.first = undefined
      this.id = crypto.randomUUID()
      if (this.slot.snapshot.version !== version) return false
      if (reset) {
        this.restored = false
        this.label('')
      }
      return true
    } catch {
      this.label('草稿仍保留，请核对后重试', true)
      return false
    } finally {
      this.blocked = false
      if (!this.stopped && this.slot.snapshot.version !== version) this.touch()
    }
  }
}

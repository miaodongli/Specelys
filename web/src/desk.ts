import { DraftGuard, discard, loadCopy, type Copy } from './drafts.ts'
import { registry, forProject, type Plugin } from './plugins.ts'
import { readAppearance, type Appearance } from './appearance.ts'
import { request, fileContent, type Project } from './library.ts'
import type { Call, Control, Receipt, WorkbenchScope } from './session'

type Op = {
  id: string
  title: string
  description: string
  mode: 'action' | 'read' | 'open' | 'save' | 'export'
  input: object
  returns: string
}
type Manifest = { operations: Op[]; permissions: string[] }
type Snapshot = { name: string; dirty: boolean; current: string; version: number }
type Reply = Receipt & { output?: Blob; name?: string }
type Task = {
  id: string
  label: string
  ctrl: AbortController
  document: string
  op: Op
  actor: 'human' | 'agent'
  ticket?: string
  resolve: (r: Reply) => void
}
type Job = { ctrl: AbortController; task: Task }
type Destination = { folder?: string; destinationProject?: string }
type View = { zoom: number; x: number; y: number; selection: string[] }
type Tab = { plugin: string; reference?: string; view?: View }
type Layout = { tabs: Tab[]; selected: string; expanded: boolean; width: number }
export type DocumentLink = {
  reference: string
  plugin: string
  path: string
  generation?: string
  updated: number
}
type SavedState = { layout: Layout | null; etag: string | null; documents: DocumentLink[] }
type Answer = { choice: string; value?: string; destination?: Destination; skip?: string[] }
export type Prompt = {
  id?: string
  title: string
  detail: string
  choices: string[]
  filename?: string
  standalone?: boolean
  fixed?: boolean
  entries?: { id: string; name: string }[]
  finish: (choice: string, value?: string, destination?: Destination, skip?: string[]) => void
}
export type Slot = {
  plugin: Plugin
  project?: Project
  scope: WorkbenchScope
  reference?: string
  savedPath?: string
  hasInput?: boolean
  saved?: (ok: boolean) => void
  view?: View
  views?: boolean
  manifest: Manifest
  instance: string
  document: string
  snapshot: Snapshot
  draft?: DraftGuard
  reportedDirty?: boolean
  port?: MessagePort
  appearance?: Appearance
  running: Map<string, Task>
  jobs: Map<string, Job>
  release: () => void
  ready: Promise<boolean>
  connected: (ok: boolean) => void
  loaded: boolean
  closed: boolean
  switching: boolean
}
const text = (v: unknown, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '')
const errorText = (e: unknown) => (e instanceof Error ? e.message : '插件调用失败')
const error = (code: string, summary: string): Receipt => ({ ok: false, code, summary })
const stale = () => error('stale', '工程或插件已经切换，请重新查询。')
const stopped = () => error('cancelled', '操作已停止，之前完成的工作仍然保留。')
const uuid = () => crypto.randomUUID()
const headers = { 'X-SPS': 'workbench' }
const key = (scope: WorkbenchScope, p: Pick<Plugin, 'id'>) =>
  scope.kind + '/' + scope.id + '/' + p.id
async function describe(p: Plugin, project?: Project): Promise<Manifest> {
  const res = await fetch(
    '/api/plugins/' +
      encodeURIComponent(p.id) +
      '/' +
      p.generation +
      (p.projects ? '?project=' + encodeURIComponent(project?.id || '') : ''),
    {
      headers,
      credentials: 'omit',
      redirect: 'error',
    },
  )
  if (!res.ok) throw Error('插件已停用、卸载或版本已变。')
  return res.json()
}
async function post(path: string, request: object, files: Blob[], signal: AbortSignal) {
  const form = new FormData()
  form.append('request', JSON.stringify(request))
  for (const f of files) form.append('file', f, 'input')
  const res = await fetch('/api/plugins/' + path, {
    method: 'POST',
    headers,
    body: form,
    credentials: 'omit',
    redirect: 'error',
    signal,
  })
  if (res.status === 413) throw Error('本次提交超过 128 MB，请减小文件或计算批次。')
  const result = await res.json()
  if (!res.ok || result.error) throw Error(result.error || '插件操作失败')
  return result
}
// A shared activation lease protects unsaved work in other tabs. Each project
// also has one writer per plugin. A failed lock never steals a live editor.
function hold(name: string, mode: LockMode) {
  return new Promise<() => void>((resolve, reject) => {
    void navigator.locks
      .request(name, { mode, ifAvailable: true }, (lock) => {
        if (!lock) throw Error('其他窗口正在使用这个插件，请先在原窗口保存并关闭工程。')
        return new Promise<void>((unlock) => resolve(unlock))
      })
      .catch(reject)
  })
}
function send(slot: Slot, payload: object) {
  if (!slot.closed) slot.port?.postMessage({ ...payload, instance: slot.instance })
}
function setSnapshot(slot: Slot, raw: any) {
  // The legacy snapshot path is never a save acknowledgement. Even a
  // misbehaving guest cannot turn off leave protection via that path.
  slot.reportedDirty =
    raw?.dirty === true ||
    (!!slot.draft?.takingSnapshot && slot.snapshot.dirty && !slot.saved && !slot.switching)
  slot.snapshot = {
    name: text(raw?.name, 90) || '未命名工程',
    dirty: slot.reportedDirty || (!!slot.draft?.restored && !slot.saved),
    current: text(raw?.current, 360),
    version: Number.isSafeInteger(raw?.version) ? raw.version : 0,
  }
}
function validView(view: View) {
  return (
    !!view &&
    Object.keys(view).every((k) => ['x', 'y', 'zoom', 'selection'].includes(k)) &&
    [view.zoom, view.x, view.y].every(Number.isFinite) &&
    Array.isArray(view.selection) &&
    view.selection.length <= 64 &&
    view.selection.every((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id))
  )
}
const issue = (plugin: string) => '插件 ' + plugin + ' 未安装或已停用，请在插件市场查看。'
export class Desk {
  private standalone: WorkbenchScope = { kind: 'standalone', id: uuid() }
  scope(project?: Project): WorkbenchScope {
    return project ? { kind: 'project', id: project.id } : this.standalone
  }
  slots = new Map<string, Slot>()
  selected = new Map<string, string>()
  opening = new Map<string, Promise<Slot>>()
  private readonly layouts = new Map<string, SavedState>()
  private readonly panes = new Map<string, { expanded: boolean; width: number }>()
  pane(project?: Project) {
    const id = this.scope(project).id
    if (!this.panes.has(id)) this.panes.set(id, { expanded: false, width: 0 })
    return this.panes.get(id)!
  }
  documents(project: Project) {
    return this.layouts.get(project.id)?.documents || []
  }
  async load(project: Project, visit = false) {
    const state = await request<SavedState>({ action: 'workbench', projectId: project.id, visit })
    const prior = this.layouts.get(project.id)
    if (!prior || !this.visible(project).length) this.layouts.set(project.id, state)
    else prior.documents = state.documents
    return state
  }
  async reopen(project: Project, plugin: Plugin, link: DocumentLink, view?: View) {
    if (plugin.generation !== link.generation || plugin.id !== link.plugin)
      throw Error('插件版本或安装已变更，请手动打开文件。')
    const bytes = await fileContent(
      project.id,
      { plugin: plugin.id, generation: plugin.generation, reference: link.reference },
      false,
      new AbortController().signal,
    )
    const slot = await this.open(project, plugin)
    const op = slot.manifest.operations.find((o) => o.mode === 'open' && o.id === 'open')
    if (!op) throw Error('此插件需手动打开保存的工程。')
    const file = new File([await bytes.arrayBuffer()], link.path.split('/').at(-1)!)
    const result = await this.execute(slot, op.id, {}, [file], 'human')
    if (!result.ok) throw Error(result.summary || '工程打开失败。')
    slot.reference = link.reference
    slot.savedPath = link.path
    if (view && slot.views) send(slot, { type: 'restoreView', view, document: slot.document })
    return slot
  }
  async restore(project: Project, plugins: Plugin[]) {
    const { layout, documents } = await this.load(project, true)
    if (!layout || this.visible(project).length) return []
    const warnings: string[] = []
    this.panes.set(project.id, { expanded: layout.expanded, width: layout.width })
    for (const t of layout.tabs) {
      const plugin = plugins.find((p) => p.id === t.plugin && forProject(p, project.id))
      if (!plugin) {
        warnings.push('有工具未启用，请在插件中检查。')
        continue
      }
      if (this.slots.has(key(this.scope(project), plugin))) continue
      try {
        if (t.reference) {
          const link = documents.find((d) => d.reference === t.reference)
          if (!link) throw Error('找不到保存的工程，请手动打开。')
          await this.reopen(project, plugin, link, t.view)
        } else await this.open(project, plugin)
      } catch (e) {
        warnings.push(plugin.name + ' · ' + errorText(e))
      }
    }
    const selected = this.visible(project).find((s) => s.plugin.id === layout.selected)
    if (selected) this.select(selected)
    return warnings
  }
  prompt?: Prompt
  async discardDraft(entry: Copy) {
    const { scope, plugin } = entry.meta
    const release = await hold('sps-doc/' + key(scope, { id: plugin }), 'exclusive')
    try {
      await discard(entry)
    } finally {
      release()
    }
  }
  async recover(entry: Copy, plugin: Plugin, project?: Project, asNew = false) {
    const { scope } = entry.meta
    if (
      plugin.digest !== entry.package ||
      plugin.id !== entry.meta.plugin ||
      !plugin.generation ||
      (scope.kind === 'project' ? scope.id !== project?.id : !!project)
    )
      throw Error('插件版本或工作范围已变化，草稿仍保留。')
    if (scope.kind === 'standalone' && scope.id !== this.standalone.id) {
      if (this.visible().length) throw Error('请先处理当前独立工作台。其他草稿仍保留。')
      this.standalone = { kind: 'standalone', id: scope.id }
    }
    const k = key(scope, plugin)
    if (this.slots.has(k) || this.opening.has(k))
      throw Error('请先处理该工具当前打开的工程，再恢复草稿。')
    const bytes = await loadCopy(entry, plugin.generation)
    if (this.slots.has(k) || this.opening.has(k) || this.scope(project).id !== scope.id)
      throw Error('工作台已变化，请重新选择。')
    const slot = await this.open(project, plugin, true)
    try {
      if (!slot.draft) throw Error('插件没有恢复接口。')
      const pane = this.pane(project)
      pane.width = entry.meta.width
      pane.expanded = entry.meta.expanded
      await slot.draft.restore(entry, bytes, asNew)
      this.rerender()
      return slot
    } catch (e) {
      if (!slot.snapshot.dirty && !slot.running.size) this.dispose(slot)
      throw e
    }
  }
  private queue: Promise<void> = Promise.resolve()
  rerender = () => {}
  reveal = () => {}
  alert = (_msg: string) => {}
  notify = (_slot: Slot, _msg: string) => {}
  current(project?: Project) {
    const scope = this.scope(project)
    return this.visible(project).find((s) => s.plugin.id === this.selected.get(scope.id))
  }
  visible(project?: Project) {
    const scope = this.scope(project)
    return Array.from(this.slots.values()).filter(
      (s) => s.scope.kind === scope.kind && s.scope.id === scope.id,
    )
  }
  select(slot: Slot) {
    if (slot.closed) return
    this.selected.set(slot.scope.id, slot.plugin.id)
    this.rerender()
  }
  private question(fields: Omit<Prompt, 'finish'>, signal?: AbortSignal) {
    const result = this.queue.then(
      () =>
        new Promise<Answer>((resolve) => {
          if (signal?.aborted) {
            resolve({ choice: '取消' })
            return
          }
          const dismiss = () => finish('取消')
          const finish: Prompt['finish'] = (choice, value, destination, skip) => {
            if (this.prompt?.finish !== finish) return
            signal?.removeEventListener('abort', dismiss)
            this.prompt = undefined
            this.rerender()
            resolve({ choice, value, destination, skip })
          }
          this.prompt = { ...fields, id: uuid(), finish }
          signal?.addEventListener('abort', dismiss, { once: true })
          this.rerender()
        }),
    )
    this.queue = result.then(() => {})
    return result
  }
  private async mount(
    project: Project | undefined,
    p: Plugin,
    activate: boolean,
    document: string = uuid(),
  ): Promise<Slot> {
    const scope = this.scope(project)
    const releaseShared = await hold('sps-active/' + p.id, 'shared')
    let releaseWriter: (() => void) | undefined
    try {
      releaseWriter = await hold('sps-doc/' + key(scope, p), 'exclusive')
      const manifest = await describe(p, project)
      let connected!: (ok: boolean) => void
      const ready = new Promise<boolean>((resolve) => {
        connected = resolve
      })
      const slot: Slot = {
        project,
        scope,
        plugin: p,
        manifest,
        instance: uuid(),
        document,
        snapshot: { name: '未命名工程', dirty: false, current: '', version: 0 },
        ready,
        connected,
        running: new Map(),
        jobs: new Map(),
        closed: false,
        loaded: false,
        switching: false,
        release: () => {
          releaseWriter?.()
          releaseShared()
        },
      }
      slot.draft = new DraftGuard(this, slot)
      this.slots.set(key(scope, p), slot)
      if (activate || !this.current(project)) this.select(slot)
      else this.rerender()
      const timer = window.setTimeout(() => connected(false), 15000)
      const ok = await ready
      clearTimeout(timer)
      if (!ok || slot.closed) {
        this.dispose(slot)
        throw Error('插件界面未能建立连接，请检查插件版本。')
      }
      return slot
    } catch (e) {
      releaseShared()
      releaseWriter?.()
      throw e
    }
  }
  async open(project: Project | undefined, p: Plugin, activate = true, document?: string) {
    if (!forProject(p, project?.id)) throw Error(issue(p.name))
    const k = key(this.scope(project), p)
    const previous = this.opening.get(k)
    if (previous) return previous
    const existing = this.slots.get(k)
    if (existing) {
      if (existing.plugin.generation !== p.generation) throw Error('插件状态已变化，请关闭原工程。')
      if (activate) this.select(existing)
      return existing
    }
    const pending = this.mount(project, p, activate, document)
    this.opening.set(k, pending)
    try {
      return await pending
    } finally {
      this.opening.delete(k)
    }
  }
  // Delivery includes inactive projects and background tabs. No command, dirty
  // flag, Agent notification or document version participates in this path.
  syncAppearance() {
    const { appearance } = readAppearance()
    for (const slot of this.slots.values()) {
      if (slot.closed || !slot.appearance || slot.appearance === appearance) continue
      send(slot, { type: 'appearance', appearance })
      slot.appearance = appearance
    }
  }
  connect(slot: Slot, frame: HTMLIFrameElement) {
    if (slot.closed || !frame.contentWindow) return
    if (slot.port) {
      this.dispose(slot)
      this.alert('插件界面已意外重新加载，已断开旧工程。')
      return
    }
    const { port1, port2 } = new MessageChannel()
    const { appearance } = readAppearance()
    slot.port = port1
    port1.onmessage = ({ data: m }) => {
      if (slot.closed || !m || m.instance !== slot.instance) return
      if (slot.draft?.receive(m)) return
      switch (m.type) {
        case 'ready':
          if (slot.loaded) break
          slot.loaded = true
          slot.views = Array.isArray(m.capabilities) && m.capabilities.includes('view/1')
          slot.draft?.ready(m.capabilities)
          if (slot.views || slot.draft?.supported)
            send(slot, { type: 'document', document: slot.document })
          if (Array.isArray(m.capabilities) && m.capabilities.includes('appearance/1')) {
            slot.appearance = appearance
            // A setting may have changed between postMessage and ready.
            this.syncAppearance()
          }
          slot.connected(true)
          setSnapshot(slot, m.state)
          slot.draft?.touch()
          this.rerender()
          break
        case 'state':
          setSnapshot(slot, m.state)
          slot.saved?.(!slot.snapshot.dirty)
          slot.draft?.touch()
          this.rerender()
          break
        case 'view':
          if (slot.views && m.document === slot.document && validView(m.view)) {
            slot.view = m.view
            slot.draft?.touch()
          }
          break
        case 'changed':
          if (!slot.draft?.busy && m.affects && typeof m.summary === 'string')
            this.notify(slot, text(m.summary))
          break
        case 'manual':
          void this.execute(slot, m.operation, m.params, m.files, 'human')
            .then((result) => {
              send(slot, { type: 'response', id: m.id, result })
            })
            .catch((e) => send(slot, { type: 'response', id: m.id, error: errorText(e) }))
          break
        case 'reply': {
          const pending = slot.running.get(m.call)
          if (pending && pending.document === m.document && m.document === slot.document)
            pending.resolve(m.result)
          break
        }
        case 'worker':
          void this.worker(slot, m)
            .then((result) => send(slot, { type: 'response', id: m.id, result }))
            .catch((e) => send(slot, { type: 'response', id: m.id, error: errorText(e) }))
          break
        case 'cancelJob':
          slot.jobs.get(m.id)?.ctrl.abort()
          break
      }
    }
    frame.contentWindow.postMessage({ type: 'sps/1', instance: slot.instance, appearance }, '*', [
      port2,
    ])
  }
  private async worker(slot: Slot, m: any) {
    const task = slot.running.get(m.call)
    if (
      !task ||
      task.ctrl.signal.aborted ||
      m.document !== slot.document ||
      task.document !== slot.document ||
      typeof m.id !== 'string' ||
      slot.jobs.has(m.id) ||
      !Array.isArray(m.files) ||
      !m.files.every((x: unknown) => x instanceof File)
    )
      throw Error('任务已关闭或请求无效。')
    const ctrl = new AbortController()
    slot.jobs.set(m.id, { ctrl, task })
    try {
      const value = await post(
        'run',
        {
          id: slot.plugin.id,
          generation: slot.plugin.generation,
          operation: task.op.id,
          job: m.id,
          workbench: slot.project?.id,
          scope: slot.scope,
          actor: task.actor,
          ticket: task.ticket,
          document: task.document,
          instance: slot.instance,
          params: m.params,
          files: m.files.map((f: File) => f.name),
        },
        m.files,
        AbortSignal.any([ctrl.signal, task.ctrl.signal]),
      )
      if (slot.closed || task.document !== slot.document || task.ctrl.signal.aborted)
        throw Error('过期任务')
      return value
    } finally {
      slot.jobs.delete(m.id)
    }
  }
  stop(slot: Slot, call?: string) {
    for (const task of slot.running.values()) {
      if (!call || call === task.id) task.ctrl.abort()
    }
    this.rerender()
  }
  private dispose(slot: Slot) {
    if (slot.closed) return
    slot.draft?.stop()
    slot.closed = true
    slot.connected(false)
    slot.saved?.(false)
    this.stop(slot)
    slot.port?.close()
    slot.release()
    this.slots.delete(key(slot.scope, slot.plugin))
    if (this.selected.get(slot.scope.id) === slot.plugin.id)
      this.selected.set(slot.scope.id, this.visible(slot.project)[0]?.plugin.id || '')
    this.rerender()
  }
  reconcile(plugins: Plugin[]) {
    for (const slot of this.slots.values()) {
      if (
        plugins.some(
          (p) =>
            p.id === slot.plugin.id &&
            forProject(p, slot.project?.id) &&
            p.generation === slot.plugin.generation,
        )
      )
        continue
      this.dispose(slot)
      this.alert(slot.plugin.name + ' 已停用、卸载或更换版本。')
    }
  }
  private async beforeSwitch(slot: Slot, closing: boolean, signal?: AbortSignal) {
    if (slot.running.size) {
      const stop = closing ? '停止计算并关闭' : '停止计算并切换'
      const { choice } = await this.question(
        {
          title: '计算仍在进行',
          detail: slot.plugin.name + ' · ' + slot.snapshot.name,
          choices: ['继续计算', stop],
        },
        signal,
      )
      if (choice !== stop) return false
      this.stop(slot)
      this.notify(slot, '用户已停止当前工程的计算，请不要重新提交已取消的操作。')
    }
    if (slot.snapshot.dirty) {
      const initialVersion = slot.snapshot.version
      const canSave = slot.manifest.operations.find((op) => op.mode === 'save')
      const { choice } = await this.question(
        {
          title: '工程有未保存的修改',
          detail:
            (slot.project?.name || '独立工作台') +
            ' / ' +
            slot.plugin.name +
            ' · ' +
            slot.snapshot.name,
          choices: ['取消', '放弃修改', ...(canSave ? ['保存'] : [])],
        },
        signal,
      )
      if (choice === '保存' && canSave) {
        const saved = await this.execute(slot, canSave.id, {}, [], 'human', signal, undefined, true)
        if (!saved.ok) {
          if (saved.code !== 'cancelled') this.alert(saved.summary || '保存失败')
          return false
        }
        if (slot.snapshot.version !== saved.version) {
          this.alert('保存期间有新修改，已保留工程。')
          return false
        }
      } else if (choice !== '放弃修改' || slot.snapshot.version !== initialVersion) return false
    }
    return !slot.closed
  }
  async close(slot: Slot) {
    if (slot.switching) return false
    slot.switching = true
    try {
      if (!(await this.beforeSwitch(slot, true))) return false
      if (slot.draft && !(await slot.draft.clear(slot.snapshot.version))) {
        this.alert('工程或草稿已变化，请保留现场并核对。')
        return false
      }
      this.dispose(slot)
      return true
    } finally {
      slot.switching = false
    }
  }
  async closeBench(project?: Project) {
    const slots = this.visible(project)
    if (slots.some((s) => s.switching || !s.loaded)) return false
    const versions = slots.map((s) => [s.document, s.snapshot.version] as const)
    const verify = () => {
      if (
        this.visible(project).length !== slots.length ||
        slots.some(
          (s, i) =>
            s.closed || s.document !== versions[i][0] || s.snapshot.version !== versions[i][1],
        )
      )
        throw Error('保存期间工程有变动，工作台仍然打开。')
    }
    slots.forEach((s) => (s.switching = true))
    try {
      if (slots.some((s) => s.running.size)) {
        const { choice } = await this.question({
          title: '仍有任务运行',
          detail: '请先停止计算，再决定是否保存。',
          choices: ['继续计算', '停止计算'],
        })
        if (choice !== '停止计算') return false
        for (const s of slots)
          if (s.running.size) {
            this.stop(s)
            this.notify(s, '用户已停止当前工程的计算，请不要重新提交已取消的操作。')
          }
      }
      const dirty = slots.filter((s) => s.snapshot.dirty)
      const entries = slots.filter(
        (s) => s.snapshot.dirty || (project && !s.reference && s.hasInput),
      )
      if (project || dirty.length) {
        const { choice, skip = [] } = await this.question({
          title: '关闭工作台',
          detail:
            (project?.name || '独立工作台') +
            ' · ' +
            (entries.length
              ? '勾选要保存的工程，未勾选的修改将放弃。'
              : '保存后可在下次打开项目时恢复布局。'),
          entries: entries.map((s) => ({
            id: s.instance,
            name: s.plugin.name + ' / ' + s.snapshot.name,
          })),
          choices: ['取消', '不保存并关闭', '保存进度'],
        })
        verify()
        if (choice === '保存进度') {
          for (const s of entries) {
            if (skip.includes(s.instance)) continue
            const op = s.manifest.operations.find((o) => o.mode === 'save')
            if (!op) throw Error(s.plugin.name + ' 不支持保存，请先手动导出。')
            const saved = await this.execute(s, op.id, {}, [], 'human', undefined, undefined, true)
            if (saved.code === 'cancelled') return false
            if (!saved.ok) throw Error(saved.summary || '保存失败。')
            verify()
            if (saved.version !== s.snapshot.version || (project && !s.reference))
              throw Error('未能确认工程版本，请核对后再关闭。')
          }
          if (project) {
            const state = this.layouts.get(project.id) || (await this.load(project))
            verify()
            const layout: Layout = {
              ...this.pane(project),
              selected: this.current(project)?.plugin.id || '',
              tabs: slots.map((s) => ({
                plugin: s.plugin.id,
                reference: s.reference,
                view: s.reference && !skip.includes(s.instance) ? s.view : undefined,
              })),
            }
            const saved = await request<SavedState>({
              action: 'workbench',
              projectId: project.id,
              etag: state.etag,
              layout,
            })
            this.layouts.set(project.id, saved)
          }
        } else if (choice !== '不保存并关闭') return false
      }
      verify()
      for (const s of slots) {
        if (s.draft && !(await s.draft.clear(s.snapshot.version)))
          throw Error('恢复副本发生变化，请保留现场并核对。')
        verify()
      }
      for (const s of slots) this.dispose(s)
      this.panes.delete(this.scope(project).id)
      return true
    } catch (e) {
      this.alert(errorText(e))
      return false
    } finally {
      slots.forEach((s) => (s.switching = false))
    }
  }
  async reserve(id: string) {
    return hold('sps-active/' + id, 'exclusive')
  }
  async manage(id: string, action: () => Promise<boolean>) {
    const targets = [...this.slots.values()].filter((s) => s.plugin.id === id)
    if (targets.some((s) => s.switching)) return false
    const versions = targets.map((s) => s.snapshot.version)
    targets.forEach((s) => (s.switching = true))
    try {
      for (const s of targets) if (!(await this.beforeSwitch(s, true))) return false
      if (targets.some((s, i) => s.snapshot.version !== versions[i]))
        throw Error('确认期间有新修改，已保留工程。')
      for (const s of targets)
        if (s.draft && !(await s.draft.clear(s.snapshot.version)))
          throw Error('恢复副本已变化，安装保持不变。')
      if (targets.some((s, i) => s.snapshot.version !== versions[i]))
        throw Error('工程已改变，安装保持不变。')
      for (const s of targets) this.dispose(s)
      const release = await hold('sps-active/' + id, 'exclusive')
      try {
        return await action()
      } finally {
        release()
      }
    } finally {
      targets.forEach((s) => (s.switching = false))
    }
  }

  private async save(slot: Slot, task: Task, reply: Reply, target?: string): Promise<Receipt> {
    if (!(reply.output instanceof Blob) || !reply.output.size)
      return error('invalid_output', '插件未提供完整的文件。')
    const actor = task.actor
    let path = target?.replace(/^\/work\//, '')
    let destination: Destination | undefined
    if (actor === 'human' || !slot.project) {
      const answer = await this.question(
        {
          title: task.op.mode === 'save' ? '保存工程' : '导出文件',
          detail:
            slot.project?.displayPath ||
            slot.project?.path ||
            '独立工作台 · 只允许本次写入，不改变当前工作范围。',
          filename:
            path ||
            (task.op.mode === 'save' && slot.savedPath) ||
            text(reply.name, 240) ||
            'result',
          standalone: !slot.project,
          fixed: actor === 'agent',
          choices: ['取消', '确认写入'],
        },
        task.ctrl.signal,
      )
      if (answer.choice !== '确认写入') return stopped()
      if (actor === 'human') path = answer.value?.trim()
      destination = answer.destination
    }
    if (!path) return error('missing_path', '请指定文件名。')
    const write = async (expected?: string) => {
      const scope = slot.scope
      const chosen = slot.project
        ? undefined
        : await request<{ token: string }>(
            {
              action: 'outputTarget',
              ...destination,
              scope,
              plugin: slot.plugin.id,
              generation: slot.plugin.generation,
              document: task.document,
              instance: slot.instance,
              operation: task.op.id,
              job: task.id,
              output: path,
              expected,
            },
            false,
            false,
            task.ctrl.signal,
          )
      if (slot.closed || task.document !== slot.document) throw Error('工程已切换，未写入。')
      return post(
        'save',
        {
          id: slot.plugin.id,
          generation: slot.plugin.generation,
          operation: task.op.id,
          job: task.id,
          document: task.document,
          instance: slot.instance,
          projectId: slot.project?.id,
          destination: chosen?.token,
          scope,
          actor: task.actor,
          ticket: task.ticket,
          output: path,
          expected,
        },
        [reply.output!],
        task.ctrl.signal,
      )
    }
    let saved = await write()
    if (saved.conflict) {
      const { choice } = await this.question(
        {
          title: '文件已存在',
          detail:
            '确认替换 ' +
            (slot.project?.name || destination?.folder || '所选项目') +
            ' / ' +
            path +
            ' ？',
          choices: ['取消', '覆盖文件'],
        },
        task.ctrl.signal,
      )
      if (choice !== '覆盖文件') return stopped()
      saved = await write(saved.version)
      if (saved.conflict)
        return error('conflict', '原文件已在确认期间变化。未覆盖，请核对后再保存。')
    }
    if (!saved.saved) throw Error('文件已改变，请另存或重试。')
    if (
      task.op.mode === 'save' &&
      !slot.closed &&
      task.document === slot.document &&
      slot.snapshot.version === reply.version
    ) {
      if (slot.project && saved.projectId === slot.project.id) {
        slot.reference = saved.reference
        slot.savedPath = path
      }
      // A write can finish while the researcher is still editing. Only
      // auto-close once the guest has acknowledged this precise revision.
      if (slot.snapshot.dirty || slot.draft?.current) {
        const confirmed = await new Promise<boolean>((resolve) => {
          const timer = window.setTimeout(() => slot.saved?.(false), 3000)
          slot.saved = (ok) => {
            window.clearTimeout(timer)
            slot.saved = undefined
            resolve(ok && slot.snapshot.version === reply.version)
          }
          send(slot, { type: 'saved', path, version: reply.version })
        })
        if (!confirmed) {
          if (slot.draft?.restored) slot.snapshot.dirty = true
          return error('stale', '文件已写入，但插件未确认当前修改已保存，工程仍然打开。')
        }
        if (slot.draft && !(await slot.draft.clear(reply.version!)))
          return error('stale', '文件已写入，草稿已改变，请核对当前版本。')
      } else send(slot, { type: 'saved', path, version: reply.version })
    }
    return {
      ok: true,
      code: 'ok',
      version: reply.version,
      summary: '已写入 ' + (actor === 'human' ? saved.path : path),
    }
  }
  private async execute(
    slot: Slot,
    operation: string,
    params: unknown,
    files: File[],
    actor: Task['actor'],
    signal?: AbortSignal,
    target?: string,
    internal = false,
    ticket?: string,
  ): Promise<Receipt> {
    const op = slot.manifest.operations.find((o) => o.id === operation)
    if (!op) return error('unknown_operation', '未声明该操作，请重新发现插件。')
    if (slot.closed || signal?.aborted) return stopped()
    if (slot.saved) return error('busy', '等待插件确认保存进度。')
    if (slot.switching && !internal) return error('busy', '正在切换工程。')
    if (
      !Array.isArray(files) ||
      files.some((f) => !(f instanceof File)) ||
      (files.length && !slot.manifest.permissions.includes('input'))
    )
      return error('invalid_files', '该插件无法接收这些文件。')
    const saving = ['save', 'export'].includes(op.mode)
    if (actor === 'agent' && saving !== !!target)
      return error(
        'invalid_output',
        saving ? '请在 output 指定委托保存的项目内相对路径。' : '本操作不能写入成果文件。',
      )
    const switching = op.mode === 'open'
    if (switching) slot.switching = true
    const ctrl = new AbortController()
    const abort = () => ctrl.abort()
    const id = uuid()
    const timer = window.setTimeout(abort, 330000)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      if (switching && !(await this.beforeSwitch(slot, false, ctrl.signal))) return stopped()
      if (ctrl.signal.aborted || slot.closed) return stopped()
      // Even local-only operations must still target an enabled generation.
      const document = slot.document
      await describe(slot.plugin, slot.project)
      if (ctrl.signal.aborted || slot.closed) return stopped()
      if (slot.document !== document || (!switching && !internal && slot.switching)) return stale()
      let resolve!: (r: Reply) => void
      const promise = new Promise<Reply>((done) => {
        resolve = done
      })
      const task = { id, document, op, ctrl, resolve, actor, ticket, label: op.title }
      ctrl.signal.addEventListener(
        'abort',
        () => {
          send(slot, { type: 'cancel', call: id })
          resolve(stopped())
        },
        { once: true },
      )
      slot.running.set(id, task)
      this.rerender()
      send(slot, { type: 'execute', call: id, operation, document, params, files, actor })
      const value = await promise
      if (ctrl.signal.aborted) return stopped()
      if (slot.closed || slot.document !== document) return stale()
      if (!value?.ok)
        return error(
          text(value?.code, 64) || 'plugin_error',
          text(value?.summary) || '插件未返回有效回执。',
        )
      if (switching) {
        const former = slot.draft
        if (former) {
          if (!(await former.clear(slot.snapshot.version)))
            this.alert('已保留先前的恢复副本，请核对。')
          slot.snapshot.dirty = slot.reportedDirty ?? slot.snapshot.dirty
        }
        slot.hasInput = files.length > 0
        slot.document = uuid()
        slot.reference = undefined
        slot.savedPath = undefined
        slot.view = undefined
        if (slot.views || slot.draft?.supported)
          send(slot, { type: 'document', document: slot.document })
        slot.draft?.touch()
      }
      if (saving) return await this.save(slot, task, value, target)
      const result: Receipt = {
        ok: true,
        code: 'ok',
        summary: text(value.summary) || op.title,
        version: value.version,
        resultId: text(value.resultId, 128) || undefined,
      }
      if (op.mode === 'read' && actor === 'agent') {
        if (JSON.stringify(value.data ?? null).length > 64000)
          return error('page_too_large', '请减小读取范围。')
        return { ...result, mode: op.mode, operation: op.id, data: value.data }
      }
      return result
    } catch (e) {
      return ctrl.signal.aborted ? stopped() : error('plugin_error', errorText(e))
    } finally {
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (switching) slot.switching = false
      slot.running.delete(id)
      for (const job of slot.jobs.values()) if (job.task.id === id) job.ctrl.abort()
      this.rerender()
    }
  }
  context(plugins: Plugin[], project?: Project): Control {
    return {
      scope: this.scope(project),
      plugins: plugins
        .filter((p) => forProject(p, project?.id))
        .map((p) => {
          const s = this.slots.get(key(this.scope(project), p))
          return {
            id: p.id,
            name: p.name,
            description: p.description,
            // A snapshot may contain instrument headers or free-form sample labels.
            document: s?.document,
            version: s?.snapshot.version,
            current: s
              ? '已打开' +
                (s.draft?.restored ? '，恢复副本' : '') +
                (s.snapshot.dirty ? '，未保存' : '') +
                ' · 版本 ' +
                s.snapshot.version
              : undefined,
          }
        }),
    }
  }
  async call(
    project: Project | undefined,
    call: Call,
    signal: AbortSignal,
    observed: Map<string, string>,
    foreground: () => boolean = () => true,
  ): Promise<Receipt> {
    const { tool, args, workspaceFiles } = call
    try {
      const plugins = (await registry()).filter((p) => forProject(p, project?.id))
      if (signal.aborted) return stopped()
      if (tool === 'plugin_discover' && !args.plugin) {
        for (const p of plugins) if (p.generation) observed.set(p.id, p.generation)
        return { ok: true, code: 'ok', data: this.context(plugins, project).plugins }
      }
      const p = plugins.find((p) => p.id === args.plugin)
      if (!p) return error('plugin_missing', issue(args.plugin || ''))
      // A new generation must be discovered again before acting on an
      // earlier answer in this turn. Re-enable in place, without a new chat.
      if (tool === 'plugin_call' && observed.has(p.id) && observed.get(p.id) !== p.generation)
        return stale()
      if (p.generation) observed.set(p.id, p.generation)
      if (tool === 'plugin_discover') {
        const m = await describe(p, project)
        const selected = m.operations.find((op) => op.id === args.operation)
        if (args.operation && !selected) return error('unknown_operation', '该操作不可用。')
        return {
          ok: true,
          code: 'ok',
          data: selected || m.operations.map(({ id, title, mode }) => ({ id, title, mode })),
        }
      }
      if (tool !== 'plugin_call' || !args.operation) return error('invalid', '操作无效。')
      const scope = this.scope(project)
      const existing = this.slots.get(key(scope, p))
      const binding = call.binding
      if (
        binding &&
        (binding.generation !== p.generation ||
          binding.scope?.kind !== scope.kind ||
          binding.scope?.id !== scope.id ||
          (binding.opening
            ? !!existing
            : binding.document !== existing?.document ||
              binding.version !== existing?.snapshot.version))
      )
        return stale()
      const slot = await this.open(project, p, !existing && foreground(), binding?.document)
      if (binding && binding.document !== slot.document) return stale()
      if (signal.aborted) return stopped()
      if (foreground() && (!existing || this.current(project) === slot)) this.reveal()
      return await this.execute(
        slot,
        args.operation,
        args.params || {},
        workspaceFiles || [],
        'agent',
        signal,
        args.output,
        false,
        call.binding ? call.id : undefined,
      )
    } catch (e) {
      return error('plugin_error', errorText(e))
    }
  }
}

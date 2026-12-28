import { registry, forProject, type Plugin } from './plugins.ts'
import { readAppearance, type Appearance } from './appearance.ts'
import type { Project } from './library'
import type { Call, Control, Receipt } from './session'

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
export type Prompt = {
  title: string
  detail: string
  choices: string[]
  filename?: string
  finish: (choice: string, value?: string) => void
}
export type Slot = {
  plugin: Plugin
  project: Project
  manifest: Manifest
  instance: string
  document: string
  snapshot: Snapshot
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
const key = (project: Project, p: Plugin) => project.id + '/' + p.id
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
  slot.snapshot = {
    name: text(raw?.name, 90) || '未命名工程',
    dirty: raw?.dirty === true,
    current: text(raw?.current, 360),
    version: Number.isSafeInteger(raw?.version) ? raw.version : 0,
  }
}
const issue = (plugin: string) => '插件 ' + plugin + ' 未安装或已停用，请在插件市场查看。'
export class Desk {
  slots = new Map<string, Slot>()
  selected = new Map<string, string>()
  opening = new Map<string, Promise<Slot>>()
  prompt?: Prompt
  private queue: Promise<void> = Promise.resolve()
  rerender = () => {}
  reveal = () => {}
  alert = (_msg: string) => {}
  notify = (_slot: Slot, _msg: string) => {}
  current(project?: Project) {
    return project ? this.slots.get(project.id + '/' + this.selected.get(project.id)) : undefined
  }
  visible(project?: Project) {
    return Array.from(this.slots.values()).filter((s) => s.project.id === project?.id)
  }
  select(slot: Slot) {
    if (slot.closed) return
    this.selected.set(slot.project.id, slot.plugin.id)
    this.rerender()
  }
  private question(fields: Omit<Prompt, 'finish'>, signal?: AbortSignal) {
    const result = this.queue.then(
      () =>
        new Promise<{ choice: string; value?: string }>((resolve) => {
          if (signal?.aborted) {
            resolve({ choice: '取消' })
            return
          }
          const dismiss = () => finish('取消')
          const finish: Prompt['finish'] = (choice, value) => {
            if (this.prompt?.finish !== finish) return
            signal?.removeEventListener('abort', dismiss)
            this.prompt = undefined
            this.rerender()
            resolve({ choice, value })
          }
          this.prompt = { ...fields, finish }
          signal?.addEventListener('abort', dismiss, { once: true })
          this.rerender()
        }),
    )
    this.queue = result.then(() => {})
    return result
  }
  private async mount(project: Project, p: Plugin, activate: boolean): Promise<Slot> {
    const releaseShared = await hold('sps-active/' + p.id, 'shared')
    let releaseWriter: (() => void) | undefined
    try {
      releaseWriter = await hold('sps-doc/' + key(project, p), 'exclusive')
      const manifest = await describe(p, project)
      let connected!: (ok: boolean) => void
      const ready = new Promise<boolean>((resolve) => {
        connected = resolve
      })
      const slot: Slot = {
        project,
        plugin: p,
        manifest,
        instance: uuid(),
        document: uuid(),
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
      this.slots.set(key(project, p), slot)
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
  async open(project: Project, p: Plugin, activate = true) {
    if (!forProject(p, project.id)) throw Error(issue(p.name))
    const k = key(project, p)
    const previous = this.opening.get(k)
    if (previous) return previous
    const existing = this.slots.get(k)
    if (existing) {
      if (existing.plugin.generation !== p.generation) throw Error('插件状态已变化，请关闭原工程。')
      if (activate) this.select(existing)
      return existing
    }
    const pending = this.mount(project, p, activate)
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
      switch (m.type) {
        case 'ready':
          if (slot.loaded) break
          slot.loaded = true
          if (Array.isArray(m.capabilities) && m.capabilities.includes('appearance/1')) {
            slot.appearance = appearance
            // A setting may have changed between postMessage and ready.
            this.syncAppearance()
          }
          slot.connected(true)
          setSnapshot(slot, m.state)
          this.rerender()
          break
        case 'state':
          setSnapshot(slot, m.state)
          this.rerender()
          break
        case 'changed':
          if (m.affects && typeof m.summary === 'string') this.notify(slot, text(m.summary))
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
          workbench: slot.project.id,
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
    slot.closed = true
    slot.connected(false)
    this.stop(slot)
    slot.port?.close()
    slot.release()
    this.slots.delete(key(slot.project, slot.plugin))
    if (this.selected.get(slot.project.id) === slot.plugin.id)
      this.selected.set(slot.project.id, this.visible(slot.project)[0]?.plugin.id || '')
    this.rerender()
  }
  reconcile(plugins: Plugin[]) {
    for (const slot of this.slots.values()) {
      if (
        plugins.some(
          (p) =>
            p.id === slot.plugin.id &&
            forProject(p, slot.project.id) &&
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
      const canSave = slot.manifest.operations.find((op) => op.mode === 'save')
      const { choice } = await this.question(
        {
          title: '工程有未保存的修改',
          detail: slot.project.name + ' / ' + slot.plugin.name + ' · ' + slot.snapshot.name,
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
      } else if (choice !== '放弃修改') return false
    }
    return !slot.closed
  }
  async close(slot: Slot) {
    if (slot.switching) return false
    slot.switching = true
    try {
      if (!(await this.beforeSwitch(slot, true))) return false
      this.dispose(slot)
      return true
    } finally {
      slot.switching = false
    }
  }
  async reserve(id: string) {
    return hold('sps-active/' + id, 'exclusive')
  }
  async manage(id: string, action: () => Promise<boolean>) {
    for (const slot of this.slots.values())
      if (slot.plugin.id === id && !(await this.close(slot))) return false
    const release = await hold('sps-active/' + id, 'exclusive')
    try {
      return await action()
    } finally {
      release()
    }
  }

  private async save(slot: Slot, task: Task, reply: Reply, target?: string): Promise<Receipt> {
    if (!(reply.output instanceof Blob) || !reply.output.size)
      return error('invalid_output', '插件未提供完整的文件。')
    const actor = task.actor
    let path = target?.replace(/^\/work\//, '')
    if (actor === 'human') {
      const { choice, value } = await this.question(
        {
          title: task.op.mode === 'save' ? '保存工程' : '导出文件',
          detail: slot.project.displayPath || slot.project.path,
          filename: text(reply.name, 240) || 'result',
          choices: ['取消', '确认写入'],
        },
        task.ctrl.signal,
      )
      if (choice !== '确认写入') return stopped()
      path = value?.trim()
    }
    if (!path) return error('missing_path', '请指定项目内的文件名。')
    const write = (expected?: string) =>
      post(
        'save',
        {
          id: slot.plugin.id,
          generation: slot.plugin.generation,
          operation: task.op.id,
          job: task.id,
          document: task.document,
          instance: slot.instance,
          projectId: slot.project.id,
          actor: task.actor,
          ticket: task.ticket,
          output: path,
          expected,
        },
        [reply.output!],
        task.ctrl.signal,
      )
    let saved = await write()
    if (saved.conflict) {
      const { choice } = await this.question(
        {
          title: '文件已存在',
          detail: '确认替换 ' + slot.project.name + ' / ' + path + ' ？',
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
    if (task.op.mode === 'save') send(slot, { type: 'saved', path, version: reply.version })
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
      if (switching) slot.document = uuid()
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
      plugins: plugins
        .filter((p) => forProject(p, project?.id))
        .map((p) => {
          const s = project && this.slots.get(key(project, p))
          return {
            id: p.id,
            name: p.name,
            description: p.description,
            // A snapshot may contain instrument headers or free-form sample labels.
            document: s?.document,
            version: s?.snapshot.version,
            current: s
              ? '已打开' + (s.snapshot.dirty ? '，未保存' : '') + ' · 版本 ' + s.snapshot.version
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
      if (!project) return error('no_project', '请先在侧栏选择项目文件夹。')
      if (tool !== 'plugin_call' || !args.operation) return error('invalid', '操作无效。')
      const existing = this.slots.get(key(project, p))
      const binding = call.binding
      if (
        binding &&
        (binding.generation !== p.generation ||
          (binding.document &&
            (binding.document !== existing?.document ||
              binding.version !== existing?.snapshot.version)))
      )
        return stale()
      const slot = await this.open(project, p, !existing && foreground())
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

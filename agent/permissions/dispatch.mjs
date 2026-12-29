import { randomUUID } from 'node:crypto'
import { Authority, fault, scopeKey } from './policy.mjs'
import {
  alias,
  listPackages,
  resourceAccess,
  selectResource,
  withPackage,
  safeName,
} from './resources.mjs'
import { validManagement } from './tools.mjs'
import { review } from './review.mjs'
import { permissionStore } from '../library.mjs'
import { checkText } from '../contract.mjs'
import { digest, uuid } from '../research/records.mjs'
import { browserParts, openInput, fileVersion, failure } from '../artifacts.mjs'
import { files } from '../platform/index.mjs'
import { reviewerEndpoint } from '../codex/index.mjs'

const enabled = (p, id) => p.enabled && (!p.projects || (!!id && p.projects.includes(id)))
export function workbenchScope(project, scope) {
  if (project && uuid(project) && (!scope || (scope.kind === 'project' && scope.id === project)))
    return { kind: 'project', id: project }
  if (!project && scope?.kind === 'standalone' && uuid(scope.id))
    return { kind: 'standalone', id: scope.id }
  if (project || scope) throw fault('forbidden')
}
const clean = (text, fallback = '') => {
  try {
    return safeName(text) ? checkText(text).slice(0, 320) : fallback
  } catch {
    return fallback
  }
}
// Never trust a page to declare that an uninstalled plugin belongs to a project.
export function localBoard(rows, state, projectId) {
  return {
    plugins: rows
      .filter((p) => enabled(p, projectId))
      .map((p) => {
        const current = state?.plugins?.find?.((item) => item?.id === p.id)
        return {
          id: p.id,
          generation: p.generation,
          name: clean(p.name, p.id),
          description: clean(p.description),
          document: current?.document,
          version: current?.version,
          current: current?.current,
        }
      }),
  }
}

// The browser holds only an unpredictable, one-shot challenge in its turn's
// response stream. There is no API for listing outstanding challenges.
export class Dispatch {
  constructor({ context, config, active, emit, expire }) {
    this.context = context
    this.active = active
    this.emit = emit
    this.host = context.host
    this.refs = context.references
    this.inputs = new Map()
    this.candidates = new Map()
    this.observed = new Map()
    this.pending = new Map()
    this.signal = active.transfers.signal
    this.signal.addEventListener(
      'abort',
      () => {
        for (const p of this.pending.values()) p.finish(null)
      },
      { once: true },
    )
    this.auth = new Authority({
      ctx: context,
      store: permissionStore,
      prompts: active.prompts,
      signal: this.signal,
      notify: (text) => emit({ kind: 'progress', text }),
      expire,
      ask: async (details) => {
        const response = await this.question('permission', {
          ...details,
          reviewAvailable: !!reviewerEndpoint(config),
        })
        return response?.choice
      },
      judge: (packet) => review(config, packet, this.signal),
    })
  }
  question(kind, details) {
    this.auth.check()
    const id = randomUUID(),
      proof = randomUUID(),
      expires = Date.now() + 180000
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(null), expires - Date.now()).unref()
      const finish = (value) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (!value || Date.now() >= expires) {
          this.emit({ kind: 'released', id })
          reject(fault(this.signal.aborted ? 'cancelled' : 'approval_timeout'))
        } else resolve(value)
      }
      this.pending.set(id, { proof, finish })
      this.emit({ kind, id, proof, expires, details })
    })
  }
  answer(id, result) {
    const call = this.pending.get(id)
    if (!call) return false
    call.finish(result?.proof === call.proof ? { ...result, id } : null)
    return true
  }
  async search({ source, query }) {
    const items = []
    const match = (value) => !query || value.toLowerCase().includes(query.toLowerCase())
    const add = (item) => {
      if (this.candidates.size >= 256) throw fault('invalid')
      const key = alias('pkg')
      this.candidates.set(key, item)
      return key
    }
    // An old path is not evidence of authority. Re-create the binding from
    // current file identity before returning any usable handle.
    const remembered = []
    if (!source) {
      for (const grant of permissionStore.remembered(this.context, 'source')) {
        try {
          const target = selectResource(grant.target)
          if (
            scopeKey({ kind: 'source', resource: target.binding, scope: target.type }) !==
            grant.binding
          )
            continue
          if (this.refs.size >= 64) break
          const ref = alias('src')
          this.refs.set(ref, grant.target)
          remembered.push({ source: ref, type: target.type })
        } catch {
          /* Offline or replaced sources cannot be silently re-authorized. */
        }
      }
    }
    if (source) {
      const path = this.refs.get(source)
      if (!path) throw fault('invalid_reference')
      const target = selectResource(path)
      await this.auth.require({
        kind: 'source',
        label: '检查外部插件来源',
        target: target.path,
        effect: '仅读取候选离线包，安装前另行确认',
        scope: target.type,
        resource: target.binding,
        verify: target.verify,
      })
      for (const entry of listPackages(target)) {
        if (!match(entry.name)) continue
        items.push({
          candidate: add({ source: entry }),
          file: safeName(entry.name) ? entry.name : '本地插件包',
          size: entry.size,
        })
      }
    } else {
      const { plugins } = await this.host({ action: 'registry' })
      for (const p of plugins) {
        if (!match(p.id + ' ' + p.name)) continue
        items.push({
          id: p.id,
          name: clean(p.name, p.id),
          installed: p.installed,
          enabled: enabled(p, this.context.projectId),
          version: p.installedVersion,
          available: p.available,
          update: p.update,
          description: clean(p.description),
          ...(p.available ? { candidate: add({ catalog: p.id }) } : {}),
        })
        if (items.length === 64) break
      }
    }
    return { ok: true, items, ...(remembered.length ? { authorizedSources: remembered } : {}) }
  }
  async packageAction(candidate, action, fields = {}) {
    const item = this.candidates.get(candidate)
    if (!item) throw fault('invalid_reference')
    const send = (fd) => this.host({ action, fd, plugin: item.catalog, ...fields })
    if (item.source) return withPackage(item.source, send)
    return send()
  }
  async inspect(candidate) {
    const item = this.candidates.get(candidate)
    const p = await this.packageAction(candidate, 'inspect')
    const { plugins } = await this.host({ action: 'registry' })
    const installed = plugins.find((row) => row.id === p.id && row.installed)
    item.checked = p
    return {
      ok: true,
      candidate,
      plugin: p.id,
      name: clean(p.name, p.id),
      version: p.version,
      permissions: p.permissions,
      protocol: p.protocol,
      operations: p.operations,
      platform: p.platform,
      compatible: true,
      source: item.source ? 'local' : 'catalog',
      trusted: false,
      installed: !!installed,
      installedVersion: installed?.installedVersion,
      enabled: !!installed && enabled(installed, this.context.projectId),
      conflict: installed?.installedVersion === p.version && installed.digest !== p.digest,
      effect: installed
        ? '更新将影响共用此安装的项目，须核对版本和新增能力'
        : '安装后所有工作台均可使用，不授予文件访问权',
    }
  }
  async mutate({ plugin, action = 'install', candidate }) {
    const updating = action === 'update'
    const packageChange = action === 'install' || updating
    const item = packageChange ? this.candidates.get(candidate) : null
    const checked = item?.checked
    if (packageChange && (!checked || (plugin && plugin !== checked.id))) throw fault('needs_check')
    plugin = plugin || checked.id
    const { plugins } = await this.host({ action: 'registry' })
    const found = plugins.find((p) => p.id === plugin && p.installed)
    if (action === 'install' && found) throw fault('conflict')
    if (action !== 'install' && !found) throw fault('plugin_missing')
    if (action === 'enable' && enabled(found, this.context.projectId))
      return { ok: true, plugin, enabled: true }
    if (action === 'enable' && found.projects && !found.projects.includes(this.context.projectId))
      throw fault('forbidden')
    const label = {
      install: '安装并启用插件',
      enable: '启用插件',
      update: '更新本机插件',
      disable: '停用本机插件',
      uninstall: '卸载本机插件',
    }[action]
    const resource = item?.source
    const spec = {
      kind: action === 'install' ? 'install' : 'manage',
      label,
      plugin,
      displayName: clean((checked ?? found).name, plugin),
      version: checked?.version ?? found?.installedVersion,
      origin: resource ? 'local' : packageChange ? 'catalog' : 'installed',
      effect:
        action === 'install'
          ? '在 SPS 全局启用，不授予文件访问权'
          : '影响使用此插件的所有工作台，保留原有范围限制',
      scope: 'all',
      target: resource
        ? [resource.target.root, resource.name].join('/')
        : clean((checked ?? found).name, plugin),
      generation: found?.generation,
      resource: digest([action, resource?.stamp, resource?.target.binding]),
      digest: checked?.digest ?? found?.digest,
      permissions: checked?.permissions ?? found?.permissions,
      verify: resource?.target.verify,
      trusted: false,
    }
    await this.auth.require(spec)
    // Browser-exclusive lease spans the commit. A running or dirty editor in
    // any other tab vetoes it. Never discard work on behalf of a model.
    const answer = await this.question('reserve', { plugin })
    try {
      if (answer.locked !== true) throw fault('busy')
      this.auth.check()
      const fields = { plugin, generation: spec.generation, digest: spec.digest }
      const result = packageChange
        ? await this.packageAction(candidate, action, fields)
        : await this.host({
            action,
            ...fields,
          })
      this.observed.delete(plugin)
      this.auth.record(spec, 'committed')
      this.emit({ kind: 'registry', plugin, action, label })
      return {
        ok: true,
        code: 'ok',
        plugin,
        action,
        version: result.version ?? found?.installedVersion,
        hint: '插件状态已更改，请重新发现可用操作。',
      }
    } finally {
      this.emit({ kind: 'released', id: answer.id })
    }
  }
  async manage(tool, args) {
    if (!validManagement(tool, args)) throw fault('invalid')
    if (tool !== 'plugin_search' || args.source) this.active.exposed = true
    this.auth.check()
    if (tool === 'plugin_search') {
      const result = await this.search(args)
      if (result.authorizedSources) this.active.exposed = true
      return result
    }
    if (tool === 'plugin_inspect') return this.inspect(args.candidate)
    if (tool === 'resource_access' && args.mode === 'authorized') {
      const sources = []
      for (const grant of permissionStore.remembered(this.context, 'external')) {
        try {
          const target = selectResource(grant.target)
          const mode = ['list', 'read', 'input'].find(
            (scope) =>
              scopeKey({ kind: 'external', scope, resource: target.binding }) === grant.binding,
          )
          if (!mode || this.refs.size >= 64) continue
          const source = alias('src')
          this.refs.set(source, grant.target)
          sources.push({ source, mode, type: target.type })
        } catch {
          /* Removed resources stay local. */
        }
      }
      return { ok: true, sources }
    }
    if (tool === 'resource_access') return resourceAccess(this, args)
    return this.mutate(args)
  }
  async permit(args, view) {
    const { plugin, operation, output } = args
    const op = await this.host({ action: 'authorize', plugin, operation })
    if (this.observed.has(plugin) && this.observed.get(plugin) !== op.generation)
      throw fault('stale')
    this.observed.set(plugin, op.generation)
    const doc = this.active.state?.plugins?.find?.((p) => p.id === plugin)
    const saving = op.mode === 'save' || op.mode === 'export'
    const input = !!args.files?.length
    if (input && !op.permissions.includes('input')) throw fault('forbidden')
    if (saving !== !!output) throw fault('invalid_output')
    if (saving) browserParts(output.replace(/^\/work\//, ''), view?.project.masks ?? [])
    const compute = op.permissions.includes('compute')
    // v1 does not individually flag which operations can invoke the worker.
    // In restricted mode cover a compute-capable read in the same approval.
    const plainRead = op.mode === 'read' && (!compute || this.auth.mode !== 'restricted')
    const kind = saving
      ? 'output'
      : input
        ? 'input'
        : plainRead
          ? 'read'
          : compute
            ? 'compute'
            : 'edit'
    const label = {
      edit: '修改工作台工程',
      input: '交给本机插件处理',
      output: this.context.projectId ? '写入项目文件' : '写入所选本机位置',
      compute: '在本机执行插件操作',
      read: '查看工程状态',
    }[kind]
    const expected = (args.files ?? []).map((path) => {
      const ext = this.inputs.get(path)
      if (ext) return ext.stamp
      const key = path.replace(/^\/work\//, '').replace(/^\.\//, '')
      const st = view?.protected.get(key)
      return st ? fileVersion(st) : view?.entries.get(key)?.original
    })
    const spec = {
      kind,
      label,
      plugin,
      digest: op.digest,
      displayName: clean(doc?.name, plugin),
      operation,
      permissions: op.permissions,
      generation: op.generation,
      document: doc?.document,
      resource: digest([this.context.scope, op.mode, operation, args.files, expected, output]),
      count: args.files?.length,
      effect: input
        ? '仅交给本机插件，模型不接收文件原件'
        : saving
          ? '写入指定文件，覆盖前再次确认'
          : '当前工程 · ' + operation,
      target:
        output ||
        (input
          ? args.files
              .map((p) => this.inputs.get(p)?.name ?? p)
              .join('、')
              .slice(0, 650)
          : plugin),
    }
    await this.auth.require(spec)
    const current = this.active.state?.plugins?.find?.((p) => p.id === plugin)
    if (current?.document !== doc?.document || current?.version !== doc?.version)
      throw fault('stale')
    return {
      generation: op.generation,
      scope: this.context.scope,
      opening: !doc?.document,
      document: doc?.document || randomUUID(),
      version: doc?.version,
      mode: op.mode,
      epoch: this.context.research?.epoch,
      expiry: Math.min(this.auth.expiry, this.context.research?.expiry || Infinity),
    }
  }
  async collect(paths, ws, view) {
    let total = 0
    const batch = []
    for (const path of paths) {
      const ext = this.inputs.get(path)
      const owner = ext ? ext.target.open() : ws
      try {
        const name = ext?.name ?? path
        const file = openInput(owner.fd, name, owner.masks)
        try {
          total += Number(file.current.size)
          if (total > 100000000 || file.current.size === 0n) return failure('file_size')
          const reason = ext
            ? fileVersion(file.current) !== ext.stamp
              ? 'file_changed'
              : null
            : view.authorize(path.replace(/^\/work\//, '').replace(/^\.\//, ''), file)
          if (reason) return failure(reason)
          this.auth.check()
          batch.push(await files.snapshot(file, this.signal))
        } finally {
          files.release(file.fd)
        }
      } finally {
        if (ext) owner.close()
      }
    }
    return { ok: true, files: batch }
  }
}

import { command, commandTools } from './permissions/commands.mjs'
import { Dispatch } from './permissions/dispatch.mjs'
import {
  taskCall,
  taskTool,
  taskInstructions,
  startTask,
  taskProgress,
  taskReceipt,
} from './task.mjs'
import {
  managementTools,
  managementInstructions,
  isManagement,
  refusal,
} from './permissions/tools.mjs'
import { digest, enabled } from './research/records.mjs'
import { activations, board } from './research/evidence.mjs'
import { restricted } from './research/view.mjs'
import { authorActions } from './research/author.mjs'
import { researchTool, researchInstructions } from './research/tool.mjs'
import {
  activeContext,
  beginRun,
  checkpoint,
  researchCall,
  safePair,
  researchEvidence,
  remember,
  verifyWorkFd,
  protectedProjectPaths,
} from './library.mjs'
import { privateOperation, localOnly, releaseScope } from './release.mjs'
import { needsClarification } from './identify.mjs'
import { ProjectView } from './project-view.mjs'
import { randomUUID } from 'node:crypto'
import { Workspace, chunkSize, failure } from './artifacts.mjs'

import { PublicError, preparationError } from './errors.mjs'
import {
  newTransport,
  CodexThread,
  turnReasoning,
  settings,
  loginError,
  hasLogin,
} from './codex/index.mjs'
import { allowed, checkText, tools, instructions, makePrompt, receipt } from './contract.mjs'
export const publicMessage = (error) =>
  error instanceof PublicError ? error.message : '本机 Agent 处理任务时出错，请重试。'

// One instance per UI conversation. Only Core can request inference or schedule a follow-up.
// This transport pairs server requests with workbench results, never executes assistant prose.
export class Session {
  constructor(emit, create = newTransport, logged = hasLogin) {
    this.emit = emit
    this.create = create
    this.logged = logged
    this.pending = new Map()
    this.transfers = Promise.resolve()
  }
  async turn(request, context = {}) {
    if (this.active) throw new PublicError('上一轮仍在进行。')
    const config = settings(request)
    let text = makePrompt(request)
    if (config.key && text.includes(config.key)) throw new PublicError('指令中包含密钥，未发送。')
    if (
      this.config &&
      (config.provider !== this.config.provider ||
        config.key !== this.config.key ||
        config.model !== this.config.model)
    ) {
      throw new PublicError('连接已更换，请新建会话后重试。')
    }
    const research = context.research && enabled(context.research)
    const boardKey = activations(request.state)
    const incoming = board(request.state)
    const closed =
      this.openDocs &&
      [...this.openDocs].some(([key, entry]) => entry.doc !== incoming.get(key)?.doc)

    if (
      this.thread &&
      (context.runtimeScope !== this.context?.runtimeScope ||
        closed ||
        (this.thread.head &&
          (this.thread.head.stream !== context.window?.stream ||
            this.thread.head.revision !== context.window?.revision)) ||
        (context.research &&
          (boardKey !== this.boardKey ||
            (this.thread.sources?.size && this.runtimeStudy !== context.research.study) ||
            (this.thread.legacy && this.context.window?.board !== context.window?.board) ||
            (this.thread.sources &&
              [...this.thread.sources].some((id) => !context.window?.sources.has(id))) ||
            this.context.research?.expiry !== context.research.expiry)))
    ) {
      this.resetThread()
      this.question = undefined
    }
    this.runtimeStudy = context.research?.study
    this.boardKey = boardKey
    if (context.layers)
      text = JSON.stringify({
        context: research ? { memory: 'active', ...context.layers } : context.layers,
        ...JSON.parse(text),
      })
    if (config.key && text.includes(config.key)) throw new PublicError('研究背景含有密钥，未发送。')
    if (this.config && !context.baseUrl && this.context?.baseUrl)
      context.baseUrl = this.context.baseUrl
    this.context = context
    const reasoning = turnReasoning(config, context, request.effort, this.thread)
    if (!this.workspace && !this.thread && config.provider === 'codex' && !this.logged())
      throw new PublicError(loginError)
    if (context.work) this.emit({ kind: 'workspace', active: true })
    try {
      if (!this.workspace && !this.thread) {
        this.config = config
        const work = context.work || process.env.SPS_SESSION_WORK
        if (work) {
          this.workspace = new Workspace(work)
          if (context.work) {
            const check = () => verifyWorkFd(work, context.workIdentity, this.workspace.fd)
            check()
            this.workspace.protect(protectedProjectPaths(work))
            this.view = new ProjectView(this.workspace, check, process.env.SPS_SESSION_WORK)
          }
        }
      }
      this.view?.refresh(context.localOutputs)
    } catch (error) {
      // A partially rebuilt projection must not survive into another turn.
      this.close()
      this.view = undefined
      this.workspace = undefined
      throw preparationError(error)
    }
    if (context.work) this.emit({ kind: 'workspace', active: false })
    let prior
    if (this.view) {
      const accepted = this.view.affirm(request.text, JSON.parse(text).workbench.plugins)
      if (this.question && accepted.some((path) => this.question.paths.includes(path)))
        prior = this.question.request
      this.question = undefined
      const inputs = this.view.mentioned([prior, request.text].filter(Boolean).join('\n'))
      const unknown = inputs.filter((row) => row.ask).map((row) => row.path)
      if (unknown.length && needsClarification(prior || request.text)) {
        this.view.askAbout(unknown)
        this.question = { paths: unknown, request: prior || request.text }
        const names = unknown
          .slice(0, 5)
          .map((p) => '「' + p.replace(/[<>*_\x60\[\]()]/g, ' ') + '」')
          .join('、')
        this.emit({
          kind: 'answer',
          text:
            '仅凭文件名和本机元数据还不能确定' +
            names +
            (unknown.length > 5 ? '等文件' : '') +
            '的数据类型。请告诉我这是什么数据、各列代表什么，或指定对应的插件。原始数据未发送给模型。',
        })
        return
      }
      if (inputs.length)
        text = JSON.stringify({ ...JSON.parse(text), previousRequest: prior, localInputs: inputs })
    }

    const fresh = !this.thread
    if (!this.thread && context.pairs?.length)
      this.emit({ kind: 'progress', text: '正在恢复这个窗口的任务背景。' })
    if (!this.thread) {
      const runtime = this.create({
        ...config,
        capacity: context.capacity,
        // Fail closed. The local project descriptor is never a fallback.
        workFd: context.work ? this.view.shell.fd : this.workspace?.fd,
        ...(this.context.baseUrl ? { baseUrl: this.context.baseUrl } : {}),
      })

      const thread = new CodexThread(runtime, config, (event) => {
        if (this.thread === thread) this.event(event)
      })
      this.thread = thread
      await this.thread.open({
        instructions:
          (research ? researchInstructions + '\n' : '') +
          instructions +
          (context.window ? '\n' + taskInstructions : '') +
          (context.host ? '\n' + managementInstructions : '') +
          (context.work
            ? '\n当前已选择项目。当前命令目录是普通源码与文档的隔离工作副本，请使用相对路径，允许命令、读取、编辑，改动提交回项目。原始数据不在副本中。通过 plugin_discover 的 inputs=true 看本地识别结果。用 plugin_call 的 files 传项目相对路径给本机插件，无须也不得用命令读取、提取或重建原始文件。tier 1 按格式选择，tier 2 为元数据线索，冲突或 tier 3 未确认时直接问用户类型和列含义，不要试读或尝试多个插件。'
            : '\n当前未选择项目，命令目录是本轮会话的临时目录，释放后不保留。'),

        tools: [
          ...tools,
          ...(context.window ? [taskTool] : []),
          ...(context.host ? [...managementTools, ...commandTools] : []),
          ...(research ? [researchTool] : []),
        ],
        history: context.pairs,
      })
    }
    if (!activeContext(context)) {
      this.resetThread()
      throw new PublicError('本轮研究授权已变化，请重新发送。')
    }
    const records = Object.values(context.layers ?? {})
      .filter(Array.isArray)
      .flat()
    this.active = {
      seen: new Set(records.filter((x) => x.text && !x.access).map((x) => x.id)),
      noteCalls: 0,
      task: context.window && startTask(context.window.task, request.text),
      state: request.state,
      exposed: records.some(restricted),
      // Track actual research dependencies. A lookup that returned no text
      // must not bind this (or all subsequent) answers to an opening board.
      sources: new Set([
        ...(context.window?.sources || []),
        ...(this.thread.sources || []),
        ...records.filter((item) => item.text && item.kind !== 'plugin').map((item) => item.id),
      ]),
      legacy: context.window?.legacy || this.thread.legacy,
      turnProgress: { completed: 0, failed: 0 },
      unconfirmed: 0,
      prompts: [...(prior ? [prior] : []), checkText(request.text)],
      transfers: new AbortController(),
    }

    if (context.host) {
      this.active.dispatch = new Dispatch({
        context,
        config,
        active: this.active,
        emit: this.emit,
        expire: () => {
          clearTimeout(this.active.timer)
          this.expire()
        },
      })
      if (context.references.size) this.active.exposed = true
    }
    try {
      beginRun(context, request.attempt, fresh, this.active)
      this.expire()
      await this.thread.start(text, reasoning)
    } catch (error) {
      this.interruptRun(this.active, 'failed')
      this.close()
      throw error
    }
  }
  resetThread() {
    const old = this.thread
    this.thread = undefined
    old?.close()
  }
  expire() {
    const until = Math.min(
      this.context?.research?.expiry || Infinity,
      this.active?.dispatch?.auth.expiry ?? Infinity,
    )
    if (!Number.isFinite(until) || !this.active) return
    const left = until - Date.now()
    if (left > 0) {
      this.active.timer = setTimeout(() => this.expire(), Math.min(2147483647, left)).unref()
    } else this.finish('error', '研究记录的授权已到期。本轮已停止，请重新发送。')
  }
  async steer(text, notice = false, current) {
    const active = this.active
    if (!active || (this.config.key && text.includes(this.config.key))) return false
    if (!activeContext(this.context)) return false
    const update = notice ? JSON.stringify({ workbenchEvent: checkText(text) }) : checkText(text)
    if (!(await this.thread.steer(update)) || this.active !== active) return false
    if (notice) {
      const scope = this.context.scope
      if (
        current &&
        scope &&
        current.scope?.kind === scope.kind &&
        current.scope.id === scope.id &&
        Array.isArray(current.plugins)
      ) {
        // The notice is delivered to Core, but identifiers and versions only
        // update the local operation guard. Never serialize this board into a prompt.
        active.state = current
      } else {
        active.exposed = true
        active.state = undefined
      }
    } else {
      active.prompts.push(update)
      if (active.task) active.task = startTask(active.task, update)
      checkpoint(this.context, active)
      active.dispatch?.auth.steer()
    }
    return true
  }
  event(event) {
    if (event.kind === 'disconnected') {
      this.view?.close()
      this.workspace?.close()
      this.finish('error', '本机 Agent 进程已断开，工作台操作已保留。')
      return
    }
    if (event.kind === 'answer' && this.active?.dispatch && this.active.changed) {
      const active = this.active
      void this.approvedSync(active)
        .then(() => {
          if (this.active === active) this.finish('answer', event.text)
        })
        .catch((error) => {
          if (this.active === active)
            this.finish(
              'error',
              error instanceof PublicError
                ? error.message
                : '未获写回许可或目标已改变，未提交剩余修改。',
            )
        })
      return
    }
    if (event.kind === 'answer' || event.kind === 'error')
      return this.finish(event.kind, event.text)
    if (event.kind === 'workspaceChanged') {
      if (this.active) this.active.changed = true
      return
    }
    if (event.kind === 'context' && this.active) {
      this.active.usage = event
      if (event.phase === 'compacted') this.active.compactedAt = Date.now()
    }
    if (event.kind !== 'tool') return this.emit(event)
    const { id, tool, args } = event
    const active = this.active
    if (!active) return this.thread.reject(id)
    if (!activeContext(this.context))
      return this.finish('error', '研究记录或授权已更新，本轮已停止。')
    if (tool === 'workspace_command' && commandTools.length && this.context.host) {
      active.changed = true
      this.emit({ kind: 'progress', text: '正在隔离工作副本执行命令' })
      void command(this.context, active, args)
        .then((result) => {
          if (this.active !== active) return
          this.emit({
            kind: 'shell',
            text: [
              '$ ' + String(args?.cmd ?? '').slice(0, 2000),
              result.output,
              '退出码 ' + (result.status ?? '未执行'),
            ]
              .filter(Boolean)
              .join('\n'),
          })
          this.thread.respond(id, result)
        })
        .catch(() => {
          if (this.active === active)
            this.thread.respond(id, { ok: false, code: 'command_unavailable' })
        })
      return
    }
    if (tool === 'window_task' && active.task) {
      const result = taskCall(active, args)
      if (result.ok && args.action !== 'get') checkpoint(this.context, active)
      return this.thread.respond(id, result)
    }
    if (tool === 'research' && this.context.research) {
      active.noteCalls++
      const output = researchCall(this.context, active, args)
      if (output.ok) {
        for (const item of output.items || []) {
          if (item.text && item.kind !== 'plugin') active.sources.add(item.id)
        }
        for (const item of output.records || []) {
          active.sources.add(item.id)
          active.wroteNote = true
        }
        if (active.retire?.length) {
          this.emit({ kind: 'retire', chats: active.retire })
          active.retire = null
        }
      }
      if (active.exposed || active.revised || active.sources.size) checkpoint(this.context, active)
      if (authorActions.includes(args?.action)) {
        const what = {
          createStudy: '创建课题',
          selectStudy: '选择工作课题',
          newPage: '新建笔记',
          appendPage: '追加笔记',
          editPage: '修订笔记',
        }[args.action]
        this.emit({
          kind: 'research',
          text: output.ok ? '已' + what : '未能' + what + '，请核对目标和委托范围。',
          warning: !output.ok,
        })
      }
      if (args?.action === 'write' || args?.action === 'review') {
        const count = output.ok
          ? output.records.reduce((n, r) => n + 1 + (r.kept?.length ?? 0), 0)
          : 0
        const saved = count ? '已整理 ' + count + ' 条研究记录' : '未更新研究记录'
        const refused = output.declined?.length
        const warning = refused
          ? '，' + refused + ' 条未写入，请核对来源和版本。'
          : !output.ok
            ? '，请检查权限和记录状态。'
            : ''
        this.emit({ kind: 'research', text: saved + warning, warning: !!warning })
      }
      return this.thread.respond(id, output)
    }
    if (active.dispatch && isManagement(tool)) {
      void active.dispatch
        .manage(tool, args)
        .then((result) => {
          if (this.active !== active) return
          active.dispatch.auth.check()
          this.thread.respond(id, result)
        })
        .catch((error) => {
          if (this.active === active) this.thread.respond(id, refusal(error))
        })
      return
    }
    const generated = tool === 'plugin_call' && args && Object.hasOwn(args, 'files')
    if (!allowed(tool, args)) {
      if (!generated) return this.thread.reject(id)
      return this.thread.respond(id, failure('invalid_files'))
    }
    if (tool === 'plugin_call' && privateOperation(args))
      return this.thread.respond(id, localOnly())
    // Descriptions are filtered static metadata. Lookup never grants data access.
    if (tool === 'plugin_discover' && args.inputs === true) {
      return this.thread.respond(id, this.view?.catalog(args.offset) ?? failure('no_project'))
    }
    if (active.dispatch && tool === 'plugin_call') {
      const send = async () => {
        if (this.active !== active) return
        if (generated) await this.approvedSync(active)
        const binding = await active.dispatch.permit(args, this.view)
        if (this.active !== active) return
        if (generated) return this.deliver(active, id, args, binding)
        this.forward(id, tool, args, binding)
      }
      const fail = (error) => {
        if (this.active === active) this.thread.respond(id, refusal(error))
      }
      if (generated) this.transfers = this.transfers.then(send).catch(fail)
      else void send().catch(fail)
      return
    }
    if (generated) {
      // Only one bounded batch is buffered at a time, even for parallel Core calls.
      this.transfers = this.transfers
        .then(() => this.deliver(active, id, args))
        .catch(() => {
          if (this.active === active) this.finish('error', '本机工作台传输中断，未确认操作结果。')
        })
      return
    }
    this.forward(id, tool, args)
  }
  forward(id, tool, args, binding) {
    if (tool === 'plugin_call' && this.active) {
      this.active.unconfirmed++
      try {
        checkpoint(this.context, this.active)
      } catch {
        this.active.unconfirmed--
        return this.finish('error', '操作未能登记，已停止，请核对现场。')
      }
    }
    const reportId = randomUUID()
    this.pending.set(reportId, { rpcId: id, tool, args, binding })
    this.emit({ kind: 'call', id: reportId, tool, args, ...(binding ? { binding } : {}) })
  }
  async deliver(active, rpcId, args, binding) {
    const signal = active.transfers.signal
    if (signal.aborted) return
    if (!this.workspace) return this.thread.respond(rpcId, failure('workspace_unavailable'))
    const origin = this.context.work ? 'project' : 'generated'
    if (this.view && active.changed) {
      if (active.dispatch) await this.approvedSync(active)
      else this.sync()
    }
    const external = args.files.some((p) => active.dispatch?.inputs.has(p))
    const batch = external
      ? await active.dispatch.collect(args.files, this.workspace, this.view)
      : await this.workspace.collect(
          args.files,
          signal,
          this.view ? (path, file) => this.view.authorize(path, file) : undefined,
        )
    if (signal.aborted) return
    if (!batch.ok) return this.thread.respond(rpcId, batch)
    active.dispatch?.auth.check()
    const id = randomUUID()
    for (const [index, file] of batch.files.entries()) {
      for (let offset = 0; offset < file.bytes.length; offset += chunkSize) {
        if (signal.aborted) return
        const data = file.bytes.subarray(offset, offset + chunkSize).toString('base64')
        await this.emit({ kind: 'artifact', id, index, data })
      }
    }
    if (signal.aborted) return
    active.dispatch?.auth.check()
    if (this.active !== active || signal.aborted) return
    active.unconfirmed++
    try {
      checkpoint(this.context, active)
    } catch {
      active.unconfirmed--
      return this.finish('error', '操作未能登记，已停止，请核对现场。')
    }
    this.pending.set(id, { rpcId, tool: 'plugin_call', args, binding })
    await this.emit({
      kind: 'call',
      id,
      tool: 'plugin_call',
      // Project-relative references go only to this local workbench, never into the tool receipt.
      ...(binding ? { binding } : {}),
      ...(!external && origin === 'project'
        ? {
            projectPaths: args.files.map((path) =>
              path
                .replace(/^\/work\//, '')
                .split('/')
                .filter((part) => part && part !== '.')
                .join('/'),
            ),
          }
        : {}),
      args: { ...args, origin, files: batch.files.map((file) => file.name) },
    })
  }
  report({ id, result }) {
    if (this.active?.dispatch?.answer(id, result)) return
    const call = this.pending.get(id)
    if (!call) return
    this.pending.delete(id)
    if (!activeContext(this.context)) return this.finish('error', '研究授权已更换，请重新发送。')
    let output
    try {
      this.active?.dispatch?.auth.check()
      if (call.binding && result?.data !== undefined && call.binding.mode !== 'read')
        throw new PublicError('回执不在本次操作范围内。')
      output = receipt(result, call, this.active?.prompts)
      if (call.binding && this.active?.dispatch) {
        this.active.dispatch.auth.record(
          {
            kind: 'plugin_call',
            plugin: call.args.plugin,
            generation: call.binding.generation,
            resource: call.args.operation,
          },
          output.ok ? 'completed' : 'failed',
        )
      }
    } catch {
      output = { ok: false, code: 'invalid_receipt' }
    }
    if (call.tool === 'plugin_call' && output.ok && this.active) {
      // Browser document IDs are used locally, never forwarded as receipt fields.
      if (result?.board) this.active.state = result.board
      const active = this.active
      const release = releaseScope(output.data, active.prompts)
      // Only the projected receipt can reach Core. Never replay a one-turn
      // disclosure (including derived values authorised by a single prompt).
      if (
        release ||
        typeof output.data?.selected === 'number' ||
        (output.data && !['summary', 'items', 'status', 'parameters'].includes(output.data.section))
      )
        active.exposed = true
      active.usedPlugin = true
      if (active.exposed) {
        try {
          checkpoint(this.context, active)
        } catch {
          return this.finish('error', '任务状态已改变，请核对工作台。')
        }
      }
      if (active.dispatch && release && call.binding) {
        const { auth } = active.dispatch
        const { plugin, operation } = call.args
        const board = active.state?.plugins?.find((p) => p.id === plugin)
        if (!board?.document || board.version !== output.version)
          return this.reply(call, { ok: false, code: 'stale' })
        const spec = {
          kind: 'derived',
          label: '向当前模型提供派生字段',
          plugin,
          operation,
          generation: call.binding.generation,
          document: board.document,
          ...release,
          resource: digest([output.resultId, output.version, release.samples]),
          effect: '仅提供本次请求中的字段',
          target:
            release.fields.join('、') +
            (release.samples.length ? ' · ' + release.samples.join('、') : '') +
            ' · ' +
            this.config.model,
        }
        void auth
          .require(spec)
          .then(async () => {
            if (this.active !== active) return
            const info = await this.context.host({ action: 'authorize', plugin, operation })
            auth.check()
            const current = active.state?.plugins?.find((p) => p.id === plugin)
            if (
              info.generation !== spec.generation ||
              current?.document !== spec.document ||
              current.version !== output.version
            )
              return this.reply(call, { ok: false, code: 'stale' })
            if (this.active === active) this.reply(call, output)
          })
          .catch((e) => {
            if (this.active === active) this.reply(call, refusal(e))
          })
        return
      }
    }
    this.reply(call, output)
  }
  reply(call, output) {
    if (call.tool === 'plugin_call' && this.active) {
      this.active.unconfirmed = Math.max(0, this.active.unconfirmed - 1)
      taskProgress(this.active, call.args.plugin, output, call.binding?.mode)
      try {
        checkpoint(this.context, this.active)
      } catch {
        return this.finish('error', '操作结果未能登记，请先核对现场。')
      }
    }
    if (call.tool === 'plugin_call' && output.ok && this.active) {
      try {
        const refs = researchEvidence(this.context, this.active.state, call.args.plugin, output)
        if (refs.length) output.references = refs.slice(0, 24)
      } catch {
        this.emit({ kind: 'progress', text: '未能保存证据索引，请在工作台复核。' })
      }
    }
    this.thread.respond(call.rpcId, output)
  }
  async approvedSync(active) {
    if (this.active !== active || !this.view || !active.changed) return
    const plan = this.view.changes()
    if (plan.size) {
      const auth = active.dispatch.auth
      const overwrites = [...plan.values()].some((x) => x.original)
      const spec = {
        kind: overwrites ? 'overwrite' : 'write',
        resource: digest([...plan]),
        label: overwrites ? '替换项目文件' : '写入新文件',
        overwrites,
        effect: '提交工作副本的 ' + plan.size + ' 个文件',
        target: [...plan.keys()].join('、'),
      }
      await auth.require(spec)
      auth.check()
      this.view.flush(plan, () => auth.check())
      auth.record(spec, 'committed')
    }
    active.changed = false
  }
  sync() {
    if (!this.view || !this.active?.changed) return
    this.view.flush()
    this.active.changed = false
  }
  finish(kind, text) {
    if (!this.active) return
    if (kind === 'answer' && !activeContext(this.context)) {
      kind = 'error'
      text = '研究记录或授权已更新，本轮未沿用。'
    }
    if (kind === 'answer') {
      try {
        if (this.active.dispatch && this.active.changed)
          throw new PublicError('项目写回范围已改变，未继续提交。')
        this.sync()
      } catch (error) {
        kind = 'error'
        text =
          error instanceof PublicError
            ? error.message
            : '工作副本未能完整写回项目。请检查文件路径、修改权限或外部修改。'
      }
    }
    this.openDocs = board(this.active.state)
    const limited = this.active.revised || this.active.exposed
    const safe = kind === 'answer' && safePair({ prompts: this.active.prompts, answer: text })
    const retainRuntime = safe && !limited
    const run = this.active
    if (this.thread?.meter?.reports) run.billing = { ...this.thread.meter }
    if (this.thread) {
      this.thread.sources = run.sources
      this.thread.legacy = run.legacy
    }
    if (kind === 'answer') {
      try {
        const scoped = run.sources.size > 0 || run.legacy
        const basis =
          scoped && !run.legacy
            ? { study: this.context.research?.study ?? null, ids: [...run.sources] }
            : undefined
        // Never split a model's prose based on guessed wording. A host-confirmed
        // action count is a separate fragment, independent of any research text.
        const publicPart =
          (basis || limited || !safe) &&
          run.task &&
          run.usedPlugin &&
          run.turnProgress.completed &&
          !run.revised
            ? {
                prompts: ['此前的工作台操作（历史状态）'],
                answer:
                  '宿主已核实操作成功 ' +
                  run.turnProgress.completed +
                  ' 次，失败 ' +
                  run.turnProgress.failed +
                  ' 次。有关研究内容需另行核验。',
                progress: taskReceipt(run.task),
              }
            : undefined
        remember(this.context, this.active.prompts, text, !scoped, {
          run,
          basis,
          publicPart,
          state: run.state,
          skip: limited || !safe,
          task: this.active.task,
          meter: this.thread?.meter,
          tools: this.active.noteCalls,
        })
        if (this.thread && this.context.window) {
          const { stream, revision } = this.context.window
          this.thread.head = { stream, revision }
        }
        if (this.context.window?.folded)
          this.emit({ kind: 'progress', text: '窗口历史已整理，保留原消息。' })
      } catch {
        this.emit({ kind: 'progress', text: '保存推理上下文失败，重开时请核对历史记录。' })
        this.resetThread()
      }
    }
    if (kind !== 'answer') this.interruptRun(run, 'failed')
    clearTimeout(this.active?.timer)
    this.active?.transfers.abort()
    this.active = null
    this.pending.clear()
    if (!retainRuntime) this.resetThread()
    this.emit({ kind, text })
  }
  interruptRun(run, reason) {
    try {
      checkpoint(this.context, run, reason)
    } catch {
      /* A concurrent revocation already sealed this request. */
    }
  }
  close() {
    if (this.active) this.interruptRun(this.active, 'interrupted')
    clearTimeout(this.active?.timer)
    this.active?.transfers.abort()
    this.active = null
    this.pending.clear()
    this.resetThread()
    this.view?.close()
    this.workspace?.close()
  }
}

import { messagesForCore, remember, verifyWorkFd, protectedProjectPaths } from './library.mjs'
import { privateOperation, localOnly } from './release.mjs'
import { needsClarification } from './identify.mjs'
import { ProjectView } from './project-view.mjs'
import { randomUUID } from 'node:crypto'
import { Workspace, chunkSize, failure } from './artifacts.mjs'
import {
  Runtime,
  PublicError,
  settings,
  safeError,
  loginError,
  hasLogin,
  apiReasoning,
} from './runtime.mjs'
import { allowed, checkText, tools, instructions, makePrompt, receipt } from './contract.mjs'

const dynamicTools = tools.map(({ name, description, parameters }) => ({
  type: 'function',
  name,
  description,
  inputSchema: parameters,
}))
const textInput = (text) => [{ type: 'text', text }]
const unavailable = { code: -32601, message: 'Unavailable for this session' }
const statusText = {
  commandExecution: '正在会话工作区执行命令',
  fileChange: '正在更新会话工作区文件',
  reasoning: '正在分析',
  webSearch: '正在搜索公开资料',
  contextCompaction: '正在整理会话上下文',
}
export const publicMessage = (error) =>
  error instanceof PublicError ? error.message : 'Agent 连接异常，请检查服务选择后重试。'

// 0.180.0 rewrites ultra and persistent into other modes. Only literal
// Responses effort values from the trusted, model-specific catalog are allowed.
const fixedEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
function turnReasoning(config, context, effort, previousOverride, model) {
  const fallback = apiReasoning(config.provider, config.model)
  const capabilities = Array.isArray(context.efforts) ? context : fallback
  const supported = (level) => fixedEfforts.has(level) && capabilities.efforts.includes(level)
  if (effort !== undefined && effort !== null && effort !== '') {
    if (!supported(effort))
      throw new PublicError('当前模型不支持此推理强度，请使用默认值或刷新模型列表。')
    return { effort }
  }
  const preferred = capabilities.defaultEffort
  const updatedDefault = config.provider !== 'codex' && preferred !== fallback.defaultEffort
  if (supported(preferred) && (previousOverride || updatedDefault)) return { effort: preferred }
  if (!previousOverride) return {}
  // turn/start omitting effort (or sending null) keeps the previous override.
  // Clear it in the existing thread if no catalog default is available.
  return {
    collaborationMode: {
      mode: 'default',
      settings: { model, reasoning_effort: null, developer_instructions: null },
    },
  }
}

// One instance per UI conversation. Only Core can request inference or schedule a follow-up.
// This transport pairs server requests with workbench results, never executes assistant prose.
export class Session {
  constructor(emit, create = (config) => new Runtime(config), logged = hasLogin) {
    this.emit = emit
    this.create = create
    this.logged = logged
    this.pending = new Map()
    this.seen = new Set()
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
    const reasoning = turnReasoning(config, context, request.effort, this.manualEffort, this.model)
    if (this.view) this.view.refresh(context.localOutputs)
    if (!this.workspace && !this.runtime) {
      if (config.provider === 'codex' && !this.logged()) throw new PublicError(loginError)
      this.context = context
      this.config = config
      const work = context.work || process.env.SPS_SESSION_WORK
      try {
        if (work) {
          this.workspace = new Workspace(work)
          if (context.work) {
            verifyWorkFd(work, context.workIdentity, this.workspace.fd)
            this.workspace.protect(protectedProjectPaths(work))
            const check = () => verifyWorkFd(work, context.workIdentity, this.workspace.fd)
            this.view = new ProjectView(this.workspace, check, process.env.SPS_SESSION_WORK)
            this.view.refresh(context.localOutputs)
          }
        }
      } catch (error) {
        this.view?.close()
        this.workspace?.close()
        this.view = undefined
        this.workspace = undefined
        if (error instanceof PublicError) throw error
        throw new PublicError('无法打开会话工作区，请检查当前项目或重新启动会话。')
      }
    }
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
    if (!this.runtime) {
      this.runtime = this.create({
        ...config,
        // Fail closed. The local project descriptor is never a fallback.
        workFd: context.work ? this.view.shell.fd : this.workspace?.fd,
        ...(this.context.baseUrl ? { baseUrl: this.context.baseUrl } : {}),
      })
      const runtime = this.runtime
      runtime.on('event', (msg) => this.event(msg))
      runtime.on('closed', () => {
        this.view?.close()
        this.workspace?.close()
        this.finish('error', '本机 Agent 进程已断开，工作台操作已保留。')
      })
      await runtime.start()
      if (config.provider === 'codex') {
        const account = await runtime.rpc('account/read', { refreshToken: false })
        if (account?.account?.type !== 'chatgpt') throw new PublicError(loginError)
      }
      const modelProvider = config.provider === 'codex' ? 'openai' : config.provider + '_api'
      const thread = await runtime.rpc('thread/start', {
        modelProvider,
        model: config.model,
        ephemeral: true,
        cwd: '/work',
        developerInstructions:
          instructions +
          (context.work
            ? '\n当前已选择项目。/work 是普通源码与文档的隔离工作副本，允许命令、读取、编辑，改动提交回项目。原始数据不在副本中。通过 plugin_discover 的 inputs=true 看本地识别结果。用 plugin_call 的 files 传项目相对路径给本机插件，无须也不得用命令读取、提取或重建原始文件。tier 1 按格式选择，tier 2 为元数据线索，冲突或 tier 3 未确认时直接问用户类型和列含义，不要试读或尝试多个插件。'
            : '\n当前未选择项目，/work 是本轮会话的临时目录，释放后不保留。'),
        dynamicTools,
      })
      if (
        thread.modelProvider !== modelProvider ||
        !thread.thread?.id ||
        (thread.cwd != null && thread.cwd !== '/work') ||
        (config.model && thread.model !== config.model) ||
        thread.sandbox?.type !== 'workspaceWrite' ||
        thread.sandbox.networkAccess !== false
      ) {
        throw new PublicError('未能核实模型或工作区权限，本轮未发送。')
      }
      this.threadId = thread.thread.id
      this.model = thread.model
      const items = messagesForCore(context)
      if (items.length) {
        await runtime.rpc('thread/inject_items', { threadId: this.threadId, items })
        this.emit({ kind: 'progress', text: '已恢复同一模型的近期对话' })
      }
    }
    this.active = {
      id: null,
      last: '',
      summary: '',
      early: [],
      prompts: [...(prior ? [prior] : []), checkText(request.text)],
      transfers: new AbortController(),
    }
    const { turn } = await this.runtime.rpc('turn/start', {
      threadId: this.threadId,
      input: textInput(text),
      ...reasoning,
    })
    this.manualEffort = Boolean(request.effort)
    if (!turn?.id) throw new PublicError('无法识别模型轮次。')
    if (!this.active) return
    this.active.id = turn.id
    for (const msg of this.active.early.splice(0)) this.event(msg)
  }
  async steer(text) {
    const id = this.active?.id
    if (!id || (this.config.key && text.includes(this.config.key))) return false
    const r = await this.runtime.rpc('turn/steer', {
      threadId: this.threadId,
      expectedTurnId: id,
      input: textInput(checkText(text)),
    })
    if (r?.turnId === id && this.active?.id === id) this.active.prompts.push(checkText(text))
    return r?.turnId === id
  }
  reject(id) {
    this.runtime.send({ id, error: unavailable })
  }
  event(msg) {
    const { id, method, params: p } = msg
    if (id != null && method !== 'item/tool/call') {
      // Only workbench calls have a client handler. No sandbox escalation is automatic.
      this.reject(id)
      return
    }
    const active = this.active
    if (!active || p?.threadId !== this.threadId) {
      if (id != null) this.reject(id)
      return
    }
    if (!active.id) {
      active.early.push(msg)
      return
    }
    if ((p.turnId || p.turn?.id) !== active.id) {
      if (id != null) this.reject(id)
      return
    }
    if (method === 'item/completed' && ['commandExecution', 'fileChange'].includes(p.item?.type))
      active.changed = true
    if (method === 'item/tool/call' && id != null) {
      const token = JSON.stringify([active.id, p.callId])
      if (p.namespace != null || typeof p.callId !== 'string' || !p.callId || this.seen.has(token))
        return this.reject(id)
      this.seen.add(token)
      const generated =
        p.tool === 'plugin_call' && p.arguments && Object.hasOwn(p.arguments, 'files')
      if (!allowed(p.tool, p.arguments)) {
        if (!generated) return this.reject(id)
        return this.respond(id, failure('invalid_files'))
      }
      if (p.tool === 'plugin_call' && privateOperation(p.arguments))
        return this.respond(id, localOnly())
      if (p.tool === 'plugin_discover' && p.arguments.inputs === true) {
        return this.respond(id, this.view?.catalog(p.arguments.offset) ?? failure('no_project'))
      }
      if (generated) {
        // Only one bounded batch is buffered at a time, even for parallel Core calls.
        this.transfers = this.transfers
          .then(() => this.deliver(active, id, p.arguments))
          .catch(() => {
            if (this.active === active) this.finish('error', '本机工作台传输中断，未确认操作结果。')
          })
        return
      }
      const reportId = randomUUID()
      this.pending.set(reportId, { rpcId: id, tool: p.tool, args: p.arguments })
      this.emit({ kind: 'call', id: reportId, tool: p.tool, args: p.arguments })
    } else if (method === 'item/started' && Object.hasOwn(statusText, p.item?.type)) {
      this.emit({ kind: 'progress', text: statusText[p.item.type] })
    } else if (method === 'item/completed' && p.item?.type === 'commandExecution') {
      const { command, aggregatedOutput, exitCode, status } = p.item
      const clean = (s) =>
        String(s ?? '')
          .replace(/\u001b\[[\d;]*[a-zA-Z]/g, '')
          .replace(/\bsk-[a-zA-Z0-9_-]{12,}/g, '[已隐藏]')
          .trim()
      let output = clean(aggregatedOutput)
      if (output.length > 6000)
        output = output.slice(0, 3000) + '\n…中间输出已省略…\n' + output.slice(-3000)
      const code =
        exitCode == null ? (status === 'inProgress' ? '仍在运行' : '已结束') : '退出码 ' + exitCode
      this.emit({
        kind: 'shell',
        text: ['$ ' + clean(command).slice(0, 2000), output, code].filter(Boolean).join('\n'),
      })
    } else if (
      method === 'item/reasoning/summaryTextDelta' &&
      typeof p.delta === 'string' &&
      ['openai', 'codex'].includes(this.config.provider)
    ) {
      // Only the public summary channel. Never forward raw reasoning events,
      // encrypted items, or a provider's internal reasoning_content.
      const part = p.delta.slice(0, Math.max(0, 12000 - active.summary.length))
      if (part) {
        active.summary += part
        this.emit({ kind: 'summaryDelta', text: part })
      }
    } else if (
      method === 'item/completed' &&
      p.item?.type === 'reasoning' &&
      ['openai', 'codex'].includes(this.config.provider)
    ) {
      const lines = Array.isArray(p.item.summary)
        ? p.item.summary.filter((line) => typeof line === 'string')
        : []
      const text = (lines.join('\n\n').trim() || active.summary.trim()).slice(0, 12000)
      active.summary = ''
      if (text) this.emit({ kind: 'summary', text })
    } else if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      this.emit({ kind: 'delta', text: p.delta })
    } else if (
      method === 'item/completed' &&
      p.item?.type === 'agentMessage' &&
      typeof p.item.text === 'string'
    ) {
      const text = p.item.text.trim()
      if (p.item.phase === 'commentary') {
        if (text) this.emit({ kind: 'commentary', text })
      } else active.last = text
    } else if (method === 'error' && !p.willRetry) {
      active.error = safeError(p.error?.message)
    } else if (method === 'turn/completed') {
      if (p.turn.status !== 'completed')
        this.finish('error', active.error || safeError(p.turn.error?.message))
      else if (!active.last) this.finish('error', '模型没有返回最终答复，请以实际工作台状态为准。')
      else this.finish('answer', active.last)
    }
  }
  async deliver(active, rpcId, args) {
    const signal = active.transfers.signal
    if (signal.aborted) return
    if (!this.workspace) return this.respond(rpcId, failure('workspace_unavailable'))
    const origin = this.context.work ? 'project' : 'generated'
    if (this.view && this.active?.changed) this.sync()
    const batch = await this.workspace.collect(
      args.files,
      signal,
      this.view ? (path, file) => this.view.authorize(path, file) : undefined,
    )
    if (signal.aborted) return
    if (!batch.ok) return this.respond(rpcId, batch)
    const id = randomUUID()
    for (const [index, file] of batch.files.entries()) {
      for (let offset = 0; offset < file.bytes.length; offset += chunkSize) {
        if (signal.aborted) return
        const data = file.bytes.subarray(offset, offset + chunkSize).toString('base64')
        await this.emit({ kind: 'artifact', id, index, data })
      }
    }
    if (signal.aborted) return
    this.pending.set(id, { rpcId, tool: 'plugin_call', args })
    await this.emit({
      kind: 'call',
      id,
      tool: 'plugin_call',
      // Project-relative references go only to this local workbench, never into the tool receipt.
      ...(origin === 'project'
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
    const call = this.pending.get(id)
    if (!call) return
    this.pending.delete(id)
    let output
    try {
      output = receipt(result, call, this.active?.prompts)
    } catch {
      output = { ok: false, code: 'invalid_receipt' }
    }
    this.respond(call.rpcId, output)
  }
  respond(rpcId, output) {
    this.runtime.send({
      id: rpcId,
      result: {
        success: output.ok,
        contentItems: [{ type: 'inputText', text: JSON.stringify(output) }],
      },
    })
  }
  sync() {
    if (!this.view || !this.active?.changed) return
    this.view.flush()
    this.active.changed = false
  }
  finish(kind, text) {
    if (!this.active) return
    if (kind === 'answer') {
      try {
        this.sync()
      } catch (error) {
        kind = 'error'
        text =
          error instanceof PublicError
            ? error.message
            : '工作副本未能完整写回项目。请检查文件路径、修改权限或外部修改。'
      }
    }
    if (kind === 'answer') {
      try {
        remember(this.context, this.active.prompts, text)
      } catch {
        this.emit({ kind: 'progress', text: '保存推理上下文失败，重开时请核对历史记录。' })
      }
    }
    this.active?.transfers.abort()
    this.active = null
    this.pending.clear()
    this.seen.clear()
    this.emit({ kind, text })
  }
  close() {
    if (this.active?.id)
      this.runtime.send({
        id: -1,
        method: 'turn/interrupt',
        params: { threadId: this.threadId, turnId: this.active.id },
      })
    this.active?.transfers.abort()
    this.active = null
    this.pending.clear()
    this.seen.clear()
    this.runtime?.stop()
    this.view?.close()
    this.workspace?.close()
  }
}

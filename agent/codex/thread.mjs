// One App Server thread per SPS session. The adapter has no plugin registry,
// filesystem policy or model loop. It only accepts events for the bound turn.
import { PublicError, loginError, apiReasoning, safeError } from './runtime.mjs'
import { estimate, tokenWindow, trigger } from '../capacity.mjs'

const dynamicTools = (tools) =>
  tools.map(({ name, description, parameters }) => ({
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
// Only literal Responses effort values from the trusted, model-specific catalog are allowed.
const fixedEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export function turnReasoning(config, context, effort, thread) {
  return {
    options: reasoningOptions(config, context, effort, thread?.manualEffort, thread?.model),
    manual: Boolean(effort),
  }
}
function reasoningOptions(config, context, effort, previousOverride, model) {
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

function messagesForCore(pairs) {
  return (pairs || []).flatMap(({ prompts, answer }) => [
    ...prompts.map((text) => ({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text }],
    })),
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] },
  ])
}

export class CodexThread {
  constructor(runtime, config, emit) {
    this.runtime = runtime
    this.config = config
    this.emit = emit
    this.capacity = config.capacity ?? tokenWindow(config.provider, config.model)
    this.used = 0
    this.estimated = true
    runtime.on('event', (message) => this.event(message))
    runtime.on('closed', () => {
      this.active = null
      this.compacting?.reject(new PublicError('压缩期间运行时已断开。'))
      this.emit({ kind: 'disconnected' })
    })
  }
  async open({ instructions, tools, history }) {
    const { runtime, config } = this
    this.used = estimate(instructions + JSON.stringify(tools) + JSON.stringify(history || []))
    await runtime.start()
    if (config.provider === 'codex') {
      const account = await runtime.rpc('account/read', { refreshToken: false })
      if (account?.account?.type !== 'chatgpt') throw new PublicError(loginError)
    }
    const modelProvider = config.provider === 'codex' ? 'openai' : config.provider + '_api'
    const isolated = Boolean(runtime.child?.spsCwd)
    const cwd = isolated ? runtime.child.spsCwd : '/work'
    const thread = await runtime.rpc('thread/start', {
      modelProvider,
      model: config.model,
      ephemeral: true,
      cwd,
      ...(isolated
        ? {
            isolatedDynamicTools: true,
            environments: [],
            baseInstructions:
              'You are the local Specelys research assistant. Use only user-authorized tools supplied by this host. Keep scientific originals private.',
          }
        : {}),

      developerInstructions: instructions,
      dynamicTools: dynamicTools(tools),
    })
    if (
      thread.modelProvider !== modelProvider ||
      !thread.thread?.id ||
      (thread.cwd != null && thread.cwd !== cwd) ||
      (isolated && thread.isolatedDynamicTools !== true) ||
      (config.model && thread.model !== config.model) ||
      thread.sandbox?.type !== (isolated ? 'readOnly' : 'workspaceWrite') ||
      thread.sandbox.networkAccess !== false
    ) {
      throw new PublicError('未能核实模型或工作区权限，本轮未发送。')
    }
    this.threadId = thread.thread.id
    this.model = thread.model
    const items = messagesForCore(history)
    if (items.length) {
      await runtime.rpc('thread/inject_items', { threadId: this.threadId, items })
      this.emit({ kind: 'progress', text: '已接续当前窗口的对话' })
    }
  }
  // For explicit maintenance/probes only. Normal auto-compaction remains
  // entirely inside Core. The RPC acknowledges scheduling, not completion.
  async compact() {
    if (this.active || this.compacting || !this.threadId)
      throw new PublicError('当前线程无法压缩。')
    const request = Promise.withResolvers()
    this.compacting = request
    const timer = setTimeout(() => request.reject(new PublicError('未能确认压缩完成。')), 60000)
    void this.runtime.rpc('thread/compact/start', { threadId: this.threadId }).catch(request.reject)
    try {
      return await request.promise
    } finally {
      clearTimeout(timer)
      this.compacting = undefined
    }
  }
  async start(text, { options, manual }) {
    if (this.compacting) throw new PublicError('正在整理会话。')
    this.meter = { reports: 0, input: 0, cached: 0, output: 0 }
    this.used += estimate(text)
    this.estimated = true
    this.showUsage()
    this.active = { id: null, last: '', summary: '', early: [], seen: new Set() }
    const { turn } = await this.runtime.rpc('turn/start', {
      threadId: this.threadId,
      input: textInput(text),
      ...options,
    })
    this.manualEffort = manual
    if (!turn?.id) throw new PublicError('无法识别模型轮次。')
    if (!this.active) return
    this.active.id = turn.id
    for (const msg of this.active.early.splice(0)) this.event(msg)
  }

  async steer(text) {
    const id = this.active?.id
    if (!id) return false
    const r = await this.runtime.rpc('turn/steer', {
      threadId: this.threadId,
      expectedTurnId: id,
      input: textInput(text),
    })

    return r?.turnId === id && this.active?.id === id
  }
  reject(id) {
    this.runtime.send({ id, error: unavailable })
  }
  showUsage(phase) {
    const used = this.used,
      capacity = this.capacity
    const next =
      phase || (this.compressing ? 'compacting' : used >= trigger(capacity) ? 'pending' : 'ready')
    if (next === 'compacting' && this.phase === next) return
    this.phase = next
    this.emit({ kind: 'context', used, capacity, estimated: this.estimated, phase: next })
  }
  event(msg) {
    const { id, method, params: p } = msg
    if (id != null && method !== 'item/tool/call') {
      // Only workbench calls have a client handler. No sandbox escalation is automatic.
      this.reject(id)
      return
    }
    if (p?.threadId === this.threadId && method === 'thread/tokenUsage/updated') {
      if (this.active?.id && p.turnId && p.turnId !== this.active.id) return
      const reported = p.tokenUsage?.modelContextWindow
      if (Number.isSafeInteger(reported) && reported > 0)
        this.capacity = Math.min(this.capacity, reported)
      const values = p.tokenUsage?.last
      this.usage =
        values &&
        Object.fromEntries(
          ['inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens']
            .filter((k) => Number.isSafeInteger(values[k]) && values[k] >= 0)
            .map((k) => [k, values[k]]),
        )
      const total = p.tokenUsage?.total?.totalTokens
      const observed =
        this.usage?.totalTokens || (this.usage?.inputTokens || 0) + (this.usage?.outputTokens || 0)
      if (observed > 0) {
        this.used = observed
        this.estimated = false
        this.showUsage()
      }
      if (
        this.active &&
        this.meter &&
        this.usage?.inputTokens > 0 &&
        Number.isSafeInteger(total) &&
        total > 0 &&
        total !== this.lastTotal
      ) {
        this.meter.reports++
        this.meter.input += this.usage.inputTokens
        this.meter.cached += this.usage.cachedInputTokens || 0
        this.meter.output += this.usage.outputTokens || 0
      }
      this.lastTotal = total
      return
    }
    if (
      p?.threadId === this.threadId &&
      p.item?.type === 'contextCompaction' &&
      (this.active?.id === p.turnId || this.compacting?.id === p.turnId)
    ) {
      if (method === 'item/started') {
        this.compressing = true
        this.showUsage('compacting')
      } else if (method === 'item/completed') {
        this.compressing = false
        this.showUsage('compacted')
      }
    }
    const job = this.compacting
    if (job && p?.threadId === this.threadId) {
      if (id != null) return this.reject(id)
      if (method === 'turn/started') job.id ??= p.turn?.id
      if (!job.id || job.id !== (p.turnId || p.turn?.id)) return
      if (method === 'item/started' && p.item?.type === 'contextCompaction') {
        job.seen = true
        this.emit({ kind: 'progress', text: statusText.contextCompaction })
      }
      if (method === 'turn/completed') {
        if (p.turn?.status === 'completed' && job.seen) job.resolve(true)
        else job.reject(new PublicError('未能核实本次压缩结果。'))
      }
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
      this.emit({ kind: 'workspaceChanged' })
    if (method === 'item/tool/call' && id != null) {
      const token = JSON.stringify([active.id, p.callId])
      if (
        p.namespace != null ||
        typeof p.callId !== 'string' ||
        !p.callId ||
        active.seen.has(token)
      )
        return this.reject(id)
      active.seen.add(token)

      this.emit({ kind: 'tool', id, tool: p.tool, args: p.arguments })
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
      active.error = safeError(p.error, this.runtime.transport?.failure)
    } else if (method === 'turn/completed') {
      if (p.turn.status !== 'completed')
        this.finish(
          'error',
          active.error || safeError(p.turn.error, this.runtime.transport?.failure),
        )
      else if (!active.last) this.finish('error', '模型没有返回最终答复，请以实际工作台状态为准。')
      else this.finish('answer', active.last)
    }
  }
  respond(rpcId, output) {
    if (this.estimated) this.used += estimate(JSON.stringify(output))
    this.runtime.send({
      id: rpcId,
      result: {
        success: output.ok,
        contentItems: [{ type: 'inputText', text: JSON.stringify(output) }],
      },
    })
  }

  finish(kind, text) {
    if (this.compressing || (kind === 'error' && this.phase === 'pending')) {
      this.compressing = false
      this.showUsage('failed')
    } else if (this.estimated && kind === 'answer') {
      this.used += estimate(text)
      this.showUsage()
    }
    this.active = null
    this.emit({ kind, text })
  }
  close() {
    if (this.active?.id)
      this.runtime.send({
        id: -1,
        method: 'turn/interrupt',
        params: { threadId: this.threadId, turnId: this.active.id },
      })

    this.active = null
    this.runtime.stop()
  }
}

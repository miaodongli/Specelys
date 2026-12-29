import { fromLocal } from './local.ts'
export type Service = 'codex' | 'openai' | 'deepseek' | 'glm' | 'kimi' | 'qwen' | `custom_${string}`
export type Settings = {
  attempt?: string
  resume?: boolean
  provider: Service
  model?: string
  effort?: string
  projectId?: string
  conversationId?: string
  studyTarget?: { study: string; page?: string; revision?: number }
}
export type WorkbenchScope = { kind: 'standalone'; id: string } | { kind: 'project'; id: string }
export type Control = {
  scope?: WorkbenchScope
  plugins: {
    id: string
    name: string
    description: string
    current?: string
    document?: string
    version?: number
  }[]
}
export type Operation = {
  plugin?: string
  operation?: string
  params?: Record<string, unknown>
  files?: string[]
  output?: string
  origin?: 'project' | 'generated'
}
export type Tool = 'plugin_call' | 'plugin_discover'
export type Call = {
  kind: 'call'
  tool: Tool
  args: Operation
  id: string
  workspaceFiles?: File[]
  binding?: {
    generation: string
    document?: string
    version?: number
    mode: string
    scope?: WorkbenchScope
    opening?: boolean
  }
}
export type Receipt = {
  ok: boolean
  code: string
  summary?: string
  resultId?: string
  version?: number
  operation?: string
  mode?: string
  data?: unknown
  board?: Control
  reference?: string
  projectId?: string
}

const headers = { 'Content-Type': 'application/json', 'X-SPS': 'workbench' }

function post(path: string, body: object, signal?: AbortSignal, keepalive = false) {
  return fromLocal(
    fetch('/api/agent' + path, {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      credentials: 'omit',
      headers,
      body: JSON.stringify(body),
      signal,
      keepalive,
    }),
    signal,
  )
}

export type AccountAction = 'status' | 'login' | 'logout' | 'cancel'
export type Account = {
  loggedIn: boolean
  pending?: boolean
  authUrl?: string
  userCode?: string
  error?: string
}
export async function account(action: AccountAction, signal: AbortSignal): Promise<Account> {
  const res = await post('/account', { action }, signal)
  const data: Account = await res.json()
  if (data.error) throw Error(data.error)
  if (!res.ok || typeof data.loggedIn !== 'boolean') throw Error('无法获取 SPS 的登录状态。')
  if (data.authUrl) {
    const url = new URL(data.authUrl)
    if (
      !['https://auth.openai.com', 'https://chatgpt.com'].includes(url.origin) ||
      url.username ||
      url.password
    )
      throw Error('授权地址无效，请重新发起登录。')
  }
  return data
}

export function closeSession(session: string) {
  // The local service also reaps abandoned sessions if the tab closes abruptly.
  void post('/close', { session }, undefined, true).catch(() => {})
}

export async function steer(
  session: string,
  text: string,
  signal: AbortSignal,
  notice = false,
  board?: Control,
) {
  const res = await post('/steer', { session, text, notice, board }, signal)
  if (!res.ok) throw Error('补充指令未送达，请等本轮结束后重新发送。')
}

// Reassemble only local, per-call file chunks. Nothing here is included in a
// model prompt, a tool receipt, or the notebook. Limit memory per batch.
export class OutputFiles {
  private chunks = new Map<string, Map<number, { parts: BlobPart[]; bytes: number }>>()
  private total = 0
  add(id: string, index: number, data: string) {
    if (
      typeof id !== 'string' ||
      !id ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      typeof data !== 'string' ||
      !data ||
      data.length > 128 * 1024
    )
      throw Error('工作区文件传输无效。')
    const files = this.chunks.get(id) || new Map<number, { parts: BlobPart[]; bytes: number }>()
    const file = files.get(index) || { parts: [], bytes: 0 }
    const raw = atob(data)
    if (!raw.length || file.bytes + raw.length > 100e6 || this.total + raw.length > 100e6)
      throw Error('工作区文件超出插件单次传输容量。')
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    file.parts.push(bytes)
    file.bytes += bytes.length
    this.total += bytes.length
    files.set(index, file)
    this.chunks.set(id, files)
  }
  take(call: Call): File[] | undefined {
    const files = this.chunks.get(call.id)
    const names = call.args?.files
    const origin = call.args?.origin
    if (!files && names === undefined && origin === undefined) return
    if (
      !files ||
      call.tool !== 'plugin_call' ||
      (origin !== undefined && origin !== 'project' && origin !== 'generated') ||
      !Array.isArray(names) ||
      !names.length ||
      names.length !== files.size
    )
      throw Error('工作区文件传输不完整。')
    const sources = names.map((name, index) => {
      const item = files.get(index)
      if (!item || typeof name !== 'string' || !name || /[\\/\x00-\x1f]/.test(name))
        throw Error('工作区文件标识无效。')
      this.total -= item.bytes
      return new File(item.parts, name, { type: 'application/octet-stream' })
    })
    this.chunks.delete(call.id)
    return sources
  }
}

export type Mode = 'restricted' | 'auto' | 'autonomous'
export type Approval = {
  kind: 'permission'
  proof: string
  id: string
  expires: number
  details: {
    label: string
    kind: string
    displayName?: string
    target: string
    effect: string
    scope?: string
    version?: string
    permissions?: string[]
    digest?: string
    plugin?: string
    origin?: string
    choices: string[]
    review: boolean
    reviewAvailable: boolean
  }
}
export type HostEvent =
  | Approval
  | { kind: 'reserve'; id: string; proof: string; details: { plugin: string } }
  | { kind: 'registry'; action: string; label: string; plugin: string }
  | { kind: 'released'; id: string }
type Update =
  | import('./context').ContextUsage
  | { kind: 'workspace'; active: boolean }
  | {
      warning?: boolean
      kind: 'research' | 'progress' | 'delta' | 'shell' | 'summary' | 'summaryDelta' | 'commentary'
      text: string
    }
export async function ask(
  settings: Settings,
  text: string,
  session: string,
  state: Control,
  signal: AbortSignal,
  handle: (call: Call) => Promise<Receipt>,
  update: (event: Update) => void,
  control?: (event: HostEvent) => Promise<object | undefined>,
) {
  // Only send this request. The trusted bridge builds the window history.
  const res = settings.resume
    ? await post(
        '/resume',
        { session, conversationId: settings.conversationId, attempt: settings.attempt },
        signal,
      )
    : await post('', { ...settings, text, session, state }, signal)
  if (settings.resume && !res.ok)
    throw Error('上一轮已断开，没有自动重新执行。请先核对操作记录和工作台。')
  if (res.status === 409) throw Error('上一次请求还在结束，请稍后重试。')
  if (res.status === 429) throw Error('本机正在处理的会话过多，请稍后重试。')
  if (!res.ok || !res.body) throw Error('SPS 本机服务未能启动本轮任务。')
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const seen = new Set<string>()
  const outputs = new OutputFiles()
  const reporting = new Set<Promise<void>>()
  let failed: unknown
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await fromLocal(reader.read(), signal)
      signal.throwIfAborted()
      if (failed) throw failed
      if (done) break
      buffer += value
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (!line.trim()) continue
        const msg = JSON.parse(line)
        if (['permission', 'reserve', 'registry', 'released'].includes(msg.kind)) {
          if (!control) throw Error('本次授权未确认，请在当前工作台重试。')
          if (msg.kind === 'registry' || msg.kind === 'released') {
            await control(msg)
            continue
          }
          if (!msg.id || !msg.proof || seen.has(msg.id)) throw Error('无效或重复的权限申请。')
          seen.add(msg.id)
          const sent = (async () => {
            const result = await control(msg)
            if (!result || signal.aborted) return
            const ack = await post(
              '/report',
              { id: msg.id, result: { ...result, proof: msg.proof } },
              signal,
            )
            if (!ack.ok) throw Error('审批已失效，请核对当前任务。')
          })().catch((error) => {
            failed = error
            void reader.cancel().catch(() => {})
          })
          reporting.add(sent)
          void sent.finally(() => reporting.delete(sent))
          continue
        }
        if (msg.kind === 'context') {
          if (
            Number.isSafeInteger(msg.used) &&
            msg.used >= 0 &&
            Number.isSafeInteger(msg.capacity) &&
            msg.capacity > 0 &&
            msg.capacity <= 256000 &&
            typeof msg.estimated === 'boolean' &&
            ['pending', 'compacting', 'compacted', 'ready', 'failed'].includes(msg.phase)
          )
            update(msg)
          continue
        }
        if (msg.kind === 'workspace') {
          update({ kind: 'workspace', active: msg.active === true })
          continue
        }
        if (msg.kind === 'error') throw Error(msg.text)
        if (msg.kind === 'answer') {
          if (typeof msg.text !== 'string' || !msg.text.trim())
            throw Error('本轮没有收到模型回复。')
          return msg.text as string
        }
        if (
          [
            'research',
            'progress',
            'delta',
            'shell',
            'summary',
            'summaryDelta',
            'commentary',
          ].includes(msg.kind)
        ) {
          if (typeof msg.text === 'string' && msg.text) update(msg)
          continue
        }
        if (msg.kind === 'artifact') {
          if (seen.has(msg.id)) throw Error('重复的文件传输。')
          outputs.add(msg.id, msg.index, msg.data)
          continue
        }
        if (msg.kind !== 'call' || !msg.id || seen.has(msg.id)) throw Error('工具请求已失效。')
        signal.throwIfAborted()
        seen.add(msg.id)
        const call = { ...msg, workspaceFiles: outputs.take(msg) }
        // A slow task in one plugin must never serialize unrelated requests.
        const sent = (async () => {
          const result = await handle(call)
          const ack = await post('/report', { id: call.id, result }, signal)
          if (!ack.ok) throw Error('Agent 已断开，完成的操作保留在工作台。')
          update({ kind: 'progress', text: '工作台已回传操作状态' })
        })().catch((error) => {
          failed = error
          void reader.cancel().catch(() => {})
        })
        reporting.add(sent)
        void sent.finally(() => reporting.delete(sent))
      }
    }
    await Promise.all(reporting)
    if (failed) throw failed
  } finally {
    await reader.cancel().catch(() => {})
  }
  throw Error('与 SPS 本机服务的连接中断，未收到完整回复。')
}

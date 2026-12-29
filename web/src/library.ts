import { fromLocal } from './local.ts'
import type { Service } from './session'
export const providers = {
  codex: 'ChatGPT',
  openai: 'OpenAI API',
  deepseek: 'DeepSeek API',
  glm: 'GLM · 按量 API',
  kimi: 'Kimi · 按量 API',
  qwen: 'Qwen · 按量 API',
}
export type Message = {
  attempt?: string
  role: 'you' | 'agent' | 'tool' | 'summary' | 'error' | 'boundary'
  text: string
  service?: string
  activity?: 'research' | 'research-warning'
  context?: string
}
// Only these model-advertised per-turn levels are selectable in this UI.
export const effortLevels = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
export type Model = {
  id: string
  name: string
  efforts: string[]
  defaultEffort?: string
  isDefault?: boolean
}
export type Connection = {
  provider: Service
  models: Model[]
  name?: string
  baseUrl?: string
  error?: string
  source?: 'cache' | 'native' | 'bundled'
  needsRefresh?: boolean
  updatedAt?: number
}
export function serviceName(service: Service, services: Connection[]) {
  if (Object.hasOwn(providers, service)) return providers[service as keyof typeof providers]
  return services.find((c) => c.provider === service)?.name || '自定义模型 API'
}
export function switchEffort(prior: string | undefined, next?: Model) {
  const supported = effortLevels.filter((v) => next?.efforts.includes(v))
  if (!prior || !supported.length) return
  return supported.includes(prior) ? prior : supported.at(-1)
}
export type Choice = { provider: Service; model: string; effort?: string }
export const selected = (services: Connection[], choice?: Choice) =>
  services.find((s) => s.provider === choice?.provider)?.models.find((m) => m.id === choice?.model)
export type Conversation = {
  id: string
  projectId: string
  provider: Service
  model: string
  messages: Message[]
  updated: number
}
export type Summary = Omit<Conversation, 'messages'> & { title: string }
export type FileEntry = { name: string; kind: 'file' | 'directory'; size?: number }
export type FolderPage = { path: string; offset: number; total: number; entries: FileEntry[] }
export type Project = { id: string; name: string; path: string; work: string; displayPath?: string }
export type Preference = {
  projectId: string
  provider?: Service
  model?: string
  tuning?: Required<Choice>[]
}
type Dir = { name: string; path: string }
type Place = Dir & { kind: 'drive' | 'root' | 'home' | 'start'; displayPath: string }
type FolderList = {
  labels: { prompt: string; drives: string; places: string }
  path: string
  displayPath: string
  parent: string
  dirs: Dir[]
  roots: Place[]
  crumbs: Dir[]
  canUse: boolean
}

export async function request<T>(
  payload: object,
  connect = false,
  persist = false,
  signal?: AbortSignal,
): Promise<T> {
  const body = JSON.stringify(payload)
  const response = await fromLocal(
    fetch(connect ? '/api/agent/connections' : '/api/library', {
      method: 'POST',
      mode: 'same-origin',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-SPS': 'workbench' },
      body,
      signal,
      keepalive: persist && new TextEncoder().encode(body).length < 48000,
    }),
    signal,
  )
  if (response.status === 413) throw Error('记录过长，请新建对话。已保存的历史仍可查看。')
  if (!response.ok) throw Error('无法访问 SPS 本机服务，请检查工作台是否仍在运行。')
  const result = await fromLocal(response.json(), signal)
  if (result?.error) throw Error(result.error)
  return result
}
export function connections(req: {
  action: 'list' | 'save' | 'refresh' | 'remove'
  provider?: Service | 'custom'
  name?: string
  baseUrl?: string
  key?: string
}) {
  return request<{ connections: Connection[]; storage?: string; created?: Service }>(req, true)
}
export function folders(path?: string) {
  return request<FolderList>({ action: 'folders', path })
}
export function createFolder(path: string, name: string) {
  return request<FolderList>({ action: 'createFolder', path, name })
}
export function addProject(path: string) {
  return request<Project>({ action: 'addProject', path })
}

let writing: Promise<void> = Promise.resolve()
export function queue<T>(fn: () => Promise<T>) {
  const done = writing.then(fn)
  writing = done.then(
    () => {},
    () => {},
  )
  return done
}
export async function index() {
  await writing
  return request<{ projects: Project[]; chats: Summary[]; preference?: Preference }>({
    action: 'index',
  })
}
export async function readChat(id: string) {
  await writing
  return request<Conversation>({ action: 'readChat', id })
}
// A model switch saves the selected receiver asynchronously. Read after that
// write without holding up new messages or submitting a model request.
export async function readWindowCount(
  { id, provider, model }: Choice & { id: string },
  plugins: { id: string; document?: string; version?: number }[],
  signal: AbortSignal,
) {
  await writing
  signal.throwIfAborted()
  return request<Partial<import('./context').WindowCount>>(
    { action: 'windowStatus', id, provider, model, state: { plugins } },
    false,
    false,
    signal,
  )
}
export function saveChat(chat: Conversation) {
  return queue(() => request<Summary>({ action: 'saveChat', chat }, false, true))
}
export function renameChat(id: string, expected: string, title: string | null) {
  return queue(() =>
    request<{ id: string; title: string }>({ action: 'renameChat', id, title, expected }),
  )
}
export function forkChat(id: string, index: number, length: number, choice: Choice) {
  return queue(() => request<Conversation>({ action: 'forkChat', id, index, length, ...choice }))
}
export function files(
  projectId: string,
  path: string,
  options: { offset?: number; locate?: string; query?: string },
  signal?: AbortSignal,
) {
  return request<FolderPage>(
    { action: 'listFiles', projectId, path, ...options },
    false,
    false,
    signal,
  )
}
export async function fileContent(
  projectId: string,
  path: string | { reference: string; plugin: string; generation?: string },
  preview: boolean,
  signal: AbortSignal,
) {
  const response = await fetch('/api/project-file', {
    method: 'POST',
    headers: { 'X-SPS': 'workbench', 'Content-Type': 'application/json' },
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    signal,
    body: JSON.stringify({ projectId, ...(typeof path === 'string' ? { path } : path), preview }),
  })
  if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') {
    const result = await response.json().catch(() => null)
    throw Error(result?.error || '读取失败，请检查本机服务。')
  }
  return response.blob()
}
export function savePreference(preference: Preference) {
  return queue(() => request<void>({ action: 'preference', preference }, false, true))
}

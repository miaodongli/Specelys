import { useEffect, useRef, useState } from 'react'
import {
  connections,
  effortLevels,
  index,
  readChat,
  renameChat,
  saveChat,
  savePreference,
  selected,
  switchEffort,
  type Choice,
  type Message,
  type Connection,
  type Conversation,
  type Project,
  type Summary,
} from './library'
import type { Service } from './session'

function blank(projectId = ''): Conversation {
  return {
    id: crypto.randomUUID(),
    projectId,
    provider: 'codex',
    model: '',
    messages: [],
    updated: Date.now(),
  }
}

function describes(a: Choice, b: Choice) {
  return a.provider === b.provider && a.model === b.model
}

export function useNotebook(discardSession: (id: string) => void) {
  const [loading, wait] = useState(true)
  const [issue, warn] = useState('')
  const [services, setServices] = useState<Connection[]>([])
  const [storage, showStorage] = useState('')
  const [selection, select] = useState<Choice>()
  const tuning = useRef<Required<Choice>[]>([])
  const currentModel = selected(services, selection)
  const choice = currentModel ? selection : undefined
  const effort = choice && tuning.current.find((item) => describes(item, choice))?.effort
  const active =
    choice && effort && effortLevels.includes(effort) && currentModel?.efforts.includes(effort)
      ? { ...choice, effort }
      : choice
  const [projects, setProjects] = useState<Project[]>([])
  const [chats, setChats] = useState<Summary[]>([])
  const [thread, setThread] = useState(() => blank())
  // Stream events may arrive in the same render. Always append to the latest snapshot.
  const current = useRef(thread)
  // A turn pins its own message history until the last serialized save. Rendering
  // another chat must not redirect late tool results, errors or the final answer.
  const running = useRef(new Map<string, Conversation>())
  function hold() {
    running.current.set(thread.id, current.current.id === thread.id ? current.current : thread)
  }
  function release() {
    running.current.delete(thread.id)
  }
  function isCurrent() {
    return current.current.id === thread.id
  }

  const setCurrent = (value: Conversation) => {
    current.current = value
    setThread(value)
  }

  useEffect(() => {
    let live = true
    async function start() {
      const [data, links] = await Promise.allSettled([index(), connections({ action: 'list' })])
      if (!live) return
      const list = links.status === 'fulfilled' ? links.value.connections : []
      setServices(list)
      if (links.status === 'fulfilled') showStorage(links.value.storage || '')
      else warn('读取本机连接失败，请在设置中重试。')
      if (data.status === 'fulfilled') {
        const { projects, chats, preference: p } = data.value
        tuning.current = p?.tuning || []
        setProjects(projects)
        setChats(chats)
        const id = projects.find((item) => item.id === p?.projectId)?.id || ''
        setCurrent({ ...current.current, projectId: id })
        if (p?.provider) {
          const candidate = { provider: p.provider, model: p.model || '' }
          if (selected(list, candidate)) select(candidate)
          else if (candidate.provider === 'codex' && list.some((s) => s.provider === 'codex')) {
            // Wait for revalidation before offering the previous model if the
            // last saved account catalog became stale. Never reroute a turn.
            select(candidate)
          } else if (links.status === 'fulfilled') remember(id)
        } else if (list.some((s) => s.provider === 'codex')) {
          select({ provider: 'codex', model: '' })
        }
      } else warn('读取本机项目和历史失败，刷新页面可重试。')
      wait(false)
    }
    void start()
    return () => {
      live = false
    }
  }, [])

  function remember(projectId: string, next?: Choice) {
    void savePreference({
      projectId,
      provider: next?.provider,
      model: next?.model,
      tuning: tuning.current,
    }).catch(() => warn('未能保存当前项目与模型偏好。'))
  }

  async function append(message: Message, next?: Choice) {
    const old = running.current.get(thread.id) ?? (isCurrent() ? current.current : thread)
    const chat = { ...old, ...next, updated: Date.now(), messages: [...old.messages, message] }
    if (running.current.has(thread.id)) running.current.set(thread.id, chat)
    if (isCurrent()) setCurrent(chat)
    try {
      const summary = await saveChat(chat)
      setChats((rows) => [summary, ...rows.filter((c) => c.id !== summary.id)])
      return true
    } catch (error) {
      warn(
        error instanceof Error
          ? '对话未能保存。' + error.message
          : '对话未能保存，请检查本机连接。',
      )
      return false
    }
  }

  async function rename(chat: Summary, title: string | null) {
    const next = await renameChat(chat.id, chat.title, title)
    setChats((rows) => rows.map((c) => (c.id === chat.id ? { ...c, title: next.title } : c)))
  }

  function tune(effort?: string) {
    if (
      !choice ||
      !currentModel ||
      (effort && (!effortLevels.includes(effort) || !currentModel.efforts.includes(effort)))
    )
      return
    const rest = tuning.current.filter((item) => !describes(item, choice))
    tuning.current = effort ? [{ ...choice, effort }, ...rest].slice(0, 128) : rest
    // A reasoning override is a turn setting, not a new thread.
    select({ ...choice })
    remember(current.current.projectId, choice)
  }

  function choose(next?: Choice, force = false, available = services) {
    if (!force && next && choice && describes(next, choice)) return
    if (running.current.has(thread.id)) return
    if (next && choice && !describes(choice, next)) {
      const level = switchEffort(
        active?.effort ?? currentModel?.defaultEffort,
        selected(available, next),
      )
      if (level) {
        const previous = tuning.current.filter((item) => !describes(item, next))
        tuning.current = [{ ...next, effort: level }, ...previous].slice(0, 128)
      }
    }
    discardSession(thread.id)
    select(next)
    const chat = current.current
    remember(chat.projectId, next)
    if (chat.messages.length && next && !describes(chat, next)) {
      void append(
        { role: 'boundary', text: '切换至 ' + (next.model || 'ChatGPT') + ' · 继续当前对话' },
        next,
      )
    }
  }

  function changed(
    list: Connection[],
    service: Service,
    intent: 'connect' | 'disconnect' | 'refresh',
    note?: string,
  ) {
    setServices(list)
    if (note) showStorage(note)
    if (intent === 'connect') {
      const models = list.find((s) => s.provider === service)?.models || []
      const preferred =
        service === 'openai' ? 'gpt-5.4-mini' : service === 'deepseek' ? 'deepseek-flash' : ''
      const model = models.find((m) => m.id === preferred) || models[0]
      choose(model && { provider: service, model: model.id }, true, list)
    } else if (choice && !selected(list, choice)) choose()
  }

  // Open the menu from local data. Revalidate in the background, keeping
  // an unrelated service or a newer login untouched if the request finishes late.
  const subscription = services.find((s) => s.provider === 'codex')
  const [refreshing, setRefreshing] = useState(false)
  useEffect(() => {
    if (!subscription?.needsRefresh) {
      setRefreshing(false)
      return
    }
    let live = true
    setRefreshing(true)
    function update(next: Connection | undefined) {
      if (!live) return
      setRefreshing(false)
      setServices((rows) =>
        rows.flatMap((row) => (row !== subscription ? [row] : next ? [next] : [])),
      )
    }
    void connections({ action: 'refresh', provider: 'codex' }).then(
      (result) => {
        const next = result.connections.find((row) => row.provider === 'codex')
        update(next ? { ...next, needsRefresh: false } : undefined)
      },
      () =>
        update({
          ...subscription,
          needsRefresh: false,
          error: '暂时无法更新账号模型，已保留本机列表。',
        }),
    )
    return () => {
      live = false
    }
  }, [subscription])

  async function restore(id: string) {
    const live = running.current.get(id)
    if (live) return live
    wait(true)
    try {
      return await readChat(id)
    } catch {
      warn('无法读取此对话，当前内容已保留。')
    } finally {
      wait(false)
    }
  }

  function visit(projectId: string, chat?: Conversation, added?: Project) {
    const next = (chat && running.current.get(chat.id)) || chat || blank(projectId)
    if (added) setProjects((list) => [added, ...list.filter((p) => p.id !== added.id)])
    if (!running.current.has(thread.id)) discardSession(thread.id)
    const restored =
      chat && selected(services, next) ? { provider: next.provider, model: next.model } : choice
    if (restored !== choice) select(restored)
    if (projectId !== thread.projectId || restored !== choice) remember(projectId, restored)
    setCurrent(next)
    return next.id
  }

  async function refreshChats() {
    try {
      setChats((await index()).chats)
    } catch {
      warn('记录已变更，未能刷新对话列表。')
    }
  }
  function move(projectId: string) {
    setCurrent({ ...current.current, projectId })
    remember(projectId, choice)
  }
  return {
    thread,
    refreshChats,
    move,
    choice: active,
    tune,
    refreshing,
    storage,
    services,
    projects,
    chats,
    loading,
    issue,
    project: projects.find((p) => p.id === thread.projectId),
    different: !!choice && !!thread.messages.length && !describes(thread, choice),
    dismiss: () => warn(''),
    choose,
    changed,
    register: (p: Project) => setProjects((rows) => [p, ...rows.filter((r) => r.id !== p.id)]),
    visit,
    restore,
    append,
    hold,
    release,
    isCurrent,
    rename,
  }
}

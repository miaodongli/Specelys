import {
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp,
  ArrowDown,
  DotsThree,
  FolderSimple,
  Plus,
  FolderOpen,
  PencilSimple,
  ArrowsOutSimple,
  ArrowRight,
  Folders,
  CircleNotch,
  ClockCounterClockwise,
  GearSix,
  Sidebar,
  Plugs,
  Question,
  SidebarSimple,
  SquaresFour,
  Square,
  NotePencil,
  Notebook,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import './lifecycle'
import './style.css'
import { ApprovalCard, ModePicker, PermissionPanel, usePermissions } from './Permissions'
import { usePlugins, forProject, type Plugin } from './plugins'
import { PluginIcon } from './PluginIcon'
import { Workbench, Frames, Decision } from './Workbench'
import { Desk, type DocumentLink } from './desk'
import { inventory, type Copy } from './drafts'
import { Dialog, Help } from './Panels'
import { loadAppearance, subscribeAppearance } from './appearance'
import { ModelPicker } from './ModelPicker'
import { Answer } from './LazyAnswer'
import { PaneDivider } from './PaneDivider'
import { Activity } from './Activity'
import { isActivity, promptIndices, shellTag } from './activities'
import { ProjectDialog, LibraryList } from './Workspace'
import { useNotebook } from './useNotebook'
import {
  request,
  selected,
  forkChat,
  type Conversation,
  type Project,
  type Summary,
} from './library'
import { Turn, nextThinking } from './turn'
import { ContextMeter, useWindowCount } from './ContextMeter'
import { phaseMessage } from './context'
import { ask, steer, type Call, type Control, type Receipt } from './session'
import './shell.css'
import './workspace.css'
import { FileContext, type FileIntent } from './ProjectLink'
import {
  ProjectMenu,
  QuickMenu,
  RenameDialog,
  ReplayDialog,
  MessageActions,
  type Replay,
} from './Conversation'
import './conversation.css'
import { LabPaper } from './brand/LabPaper'
import { LabCat } from './brand/LabCat'
import './brand/lab.css'

const ModelPanel = lazy(() => import('./ModelPanel'))
const Marketplace = lazy(() => import('./Marketplace'))
import type { Target } from './space'
const ResearchSpace = lazy(() => import('./ResearchSpace'))
const Research = lazy(() => import('./Research'))
const ProjectFiles = lazy(() => import('./ProjectFiles'))
type Panel =
  'model' | 'help' | 'project' | 'library' | 'research' | 'permissions' | 'external' | null
type Action = 'dialog' | 'work' | 'hub' | 'market' | 'space'
function Icon({
  title,
  onClick,
  children,
  selected = false,
  disabled = false,
}: {
  title: string
  onClick: () => void
  children: ReactNode
  selected?: boolean
  disabled?: boolean
}) {
  return (
    <button
      className={'icon' + (selected ? ' active' : '')}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
const logo = <img className="brand-mark" src="/sps.svg" alt="" width={25} height={25} />
const idleMs = 10 * 60_000 // Matches the backend's session lease.
function App() {
  const [page, open] = useState<Action>('dialog')
  const [panel, setPanel] = useState<Panel>(null)
  const [target, showFiles] = useState<FileIntent>()
  const [renaming, rename] = useState<Summary>()
  const [replay, setReplay] = useState<Replay>()
  const [away, setAway] = useState(false)
  const [studyTarget, setStudyTarget] = useState<Target>()
  const [studySide, expandStudy] = useState(false)
  const [researchVersion, bump] = useState(0)
  const [loadedSpace, loadSpace] = useState(false)
  const space = page === 'space'
  function studyHome() {
    setPanel(null)
    loadSpace(true)
    navigate('space')
  }
  function quickResearch() {
    if (!thread.messages.length) studyHome()
    else setPanel('research')
  }
  const [chat, expand] = useState(true)
  const [focus, fullscreen] = useState(false)
  const store = usePlugins()
  const [marketId, setMarketId] = useState<string>()
  const previousPage = useRef<Action>('dialog')
  const previous = useRef(new Map<string, Conversation>())
  const [tab, selectTab] = useState<'chat' | 'events'>('chat')
  const [desk] = useState(() => new Desk())
  useEffect(() => subscribeAppearance(() => desk.syncAppearance()), [desk])
  const [, redraw] = useState(0)
  const refresh = () => redraw((n) => n + 1)
  const [benchProject, setBenchProject] = useState<Project>()
  const [tools, showTools] = useState(false)
  const [opening, setOpening] = useState(false)
  const boardChats = useRef(new Map<string, Conversation>())
  const serial = useRef(0)
  const [compact, collapse] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const paneRef = useRef<HTMLElement>(null)
  const follow = useRef(true)
  const stream = useRef<HTMLDivElement>(null)
  const tasks = useRef(new Map<string, Turn>())
  const lastThinking = useRef('')
  function taskFor(id: string, project: string) {
    const found = tasks.current.get(id)
    if (found) return found
    const task = new Turn(id, project)
    tasks.current.set(id, task)
    return task
  }
  const notebook = useNotebook((id) => {
    const old = tasks.current.get(id)
    if (old) {
      old.disconnect()
      old.usage = undefined
    }
  })
  const { choice: settings, services, thread, project: activeProject, append: msg } = notebook
  const { projectId, id: conversationId, messages } = thread
  const task = taskFor(conversationId, projectId)
  const policy = usePermissions(projectId, retireTasks)
  function retireTasks(ids: string[]) {
    for (const id of ids) {
      const turn = tasks.current.get(id)
      if (!turn) continue
      if (turn.queued.length) turn.draft = [turn.draft, ...turn.queued].filter(Boolean).join('\n')
      turn.windowMeter = {}
      turn.cancel()
      turn.disconnect()
    }
    refresh()
  }
  const latestPlugins = useRef(store.plugins)
  latestPlugins.current = store.plugins
  task.projectId = projectId
  const { draft: text, events, queued, progress, partial, error } = task
  const busy = task.request ? 'agent' : null
  const sending = !!task.supplement
  function type(value: string | ((old: string) => string)) {
    task.draft = typeof value === 'function' ? value(task.draft) : value
    refresh()
  }
  function enqueue(value: string[] | ((old: string[]) => string[])) {
    task.queued = typeof value === 'function' ? value(task.queued) : value
    refresh()
  }
  function report(value: string) {
    task.error = value
    refresh()
  }
  const fileContext = useMemo(
    () =>
      activeProject
        ? {
            project: activeProject.id,
            root: activeProject.path,
            chat: conversationId,
            open: showFiles,
          }
        : null,
    [activeProject, conversationId],
  )
  function openFiles() {
    if (activeProject) showFiles({ path: '', folder: true })
    else setPanel('project')
  }
  const responseLabel = settings?.model
    ? selected(services, settings)?.name || '当前模型'
    : '默认模型'
  const [restoring, setRestoring] = useState(false)
  const switching = useRef(false)
  const initialRoute = useRef(true)
  const locked = notebook.loading || restoring
  const anyBusy = [...tasks.current.values()].some((t) => t.request)
  const work = page === 'work',
    side = (work && chat && !focus) || (space && studySide)
  const active = desk.current(activeProject)
  const bench = desk.current(benchProject)
  const scopeId = desk.scope(benchProject).id
  const layout = desk.pane(benchProject)
  if (work && projectId === (benchProject?.id || '')) {
    boardChats.current.set(scopeId, thread)
    layout.expanded = chat
  }
  const state = (): Control => desk.context(latestPlugins.current, activeProject)
  const windowCount = useWindowCount(thread, task, researchVersion, state())
  desk.rerender = () => redraw((n) => n + 1)
  const [deskIssue, notifyDesk] = useState('')
  desk.alert = notifyDesk
  desk.reveal = () => {
    if (page === 'dialog') {
      setBenchProject(activeProject)
      navigate('work')
      expand(true)
    }
  }
  desk.notify = (slot, note) => {
    for (const run of tasks.current.values()) {
      if ((slot.project?.id || '') !== run.projectId) continue
      const ctrl = run.request
      if (run === task || ctrl) run.record(slot.plugin.name + ' · ' + note)
      if (!ctrl || ctrl.signal.aborted || !run.session || !run.inUse.has(slot.plugin.id)) continue
      // The plugin's human-readable change message is for this computer only.
      const update =
        '工作台人工变更（' +
        slot.plugin.id +
        '）。' +
        (note === '用户已停止当前工程的计算，请不要重新提交已取消的操作。'
          ? '用户已停止当前计算，不要重试。'
          : '本机工程或参数已更新。请重新读取当前版本和参数，丢弃受影响的旧结论。')
      void steer(
        run.session,
        update,
        ctrl.signal,
        true,
        desk.context(latestPlugins.current, slot.project),
      )
        .then(() => {
          if (run.request === ctrl) {
            run.record('已同步人工修改')
            refresh()
          }
        })
        .catch(() => {
          if (run.request === ctrl && !ctrl.signal.aborted) {
            run.error = '本轮未确认收到人工修改。请核对最新工程结果。'
            refresh()
          }
        })
    }
    refresh()
  }
  useEffect(() => {
    if (!store.loading && !store.error) {
      desk.reconcile(store.plugins)
      if (work && !desk.current(benchProject) && !opening) workbench()
    }
  }, [store.plugins, store.loading])
  useEffect(() => {
    function guard(e: BeforeUnloadEvent) {
      if (
        [...tasks.current.values()].some((t) => t.request) ||
        [...desk.slots.values()].some((slot) => slot.snapshot.dirty || slot.running.size)
      ) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [desk])
  function record(s: string) {
    task.record(s)
    refresh()
  }
  function navigate(target: Action) {
    serial.current++
    setOpening(false)
    showFiles(undefined)
    open(target)
    fullscreen(false)
    selectTab('chat')
  }
  function market(id?: string) {
    if (page !== 'market') previousPage.current = page
    setMarketId(id)
    setPanel(null)
    navigate('market')
    void store.refresh()
  }

  function resumeHere() {
    setBenchProject(activeProject)
    expand(true)
    navigate('work')
  }
  async function enterBench(project?: Project, plugin?: Plugin, doc?: DocumentLink) {
    if (locked || opening) return
    const token = ++serial.current
    const id = project?.id || ''
    const key = desk.scope(project).id
    const live = desk.visible(project).length > 0
    const prior = live ? boardChats.current.get(key) : undefined
    const warnings: string[] = []
    notifyDesk('')
    setOpening(true)
    report('')
    try {
      if (project) notebook.register(project)
      if (!plugin && project) {
        const pending =
          !live &&
          (await inventory()).items.some((item) => item.versions[0].meta.scope.id === project.id)
        if (pending) {
          await desk.load(project, true)
          warnings.push('这个项目有本机恢复草稿，请选择副本，或打开新的空白工程。')
        } else warnings.push(...(await desk.restore(project, latestPlugins.current)))
      }
      if (plugin) {
        if (!forProject(plugin, id)) return market(plugin.id)
        if (project && !live) await desk.load(project, true)
        if (token !== serial.current) return
        if (doc && project) await desk.reopen(project, plugin, doc)
        else await desk.open(project, plugin)
      }
      if (token !== serial.current) return
      setBenchProject(project)
      if (desk.current(project)) {
        const old =
          prior && notebook.chats.some((c) => c.id === prior.id)
            ? prior.id === conversationId
              ? thread
              : await notebook.restore(prior.id)
            : prior
        if (token !== serial.current) return
        if (!old || old.id !== conversationId || thread.projectId !== id)
          activate(id, old?.projectId === id ? old : undefined)
        expand(desk.pane(project).expanded)
        navigate('work')
      } else {
        showTools(true)
        navigate('hub')
      }
      if (warnings.length) desk.alert(warnings.join(' '))
    } catch (e) {
      if (token === serial.current) desk.alert(fail(e, false))
    } finally {
      if (token === serial.current) setOpening(false)
    }
  }
  async function recoverCopies(copies: Copy[], asNew = false, reload = false) {
    if (!copies.length || locked || opening) return
    const scope = copies[0].meta.scope
    const project =
      scope.kind === 'project' ? notebook.projects.find((p) => p.id === scope.id) : undefined
    if (scope.kind === 'project' && !project) {
      desk.alert('原项目不可用，恢复草稿已保留。')
      return
    }
    const token = ++serial.current
    notifyDesk('')
    setOpening(true)
    let opened = false
    const warnings: string[] = []
    try {
      if (project) await desk.load(project, true)
      let preferred
      for (const copy of [...copies].sort((a, b) => a.meta.position - b.meta.position)) {
        if (serial.current !== token) return
        if (copy.meta.scope.id !== scope.id || copy.meta.scope.kind !== scope.kind) continue
        const plugin = latestPlugins.current.find((p) => p.id === copy.meta.plugin)
        if (!plugin || !forProject(plugin, project?.id) || plugin.digest !== copy.package) {
          warnings.push('请在原插件中恢复，未打开的草稿仍保留。')
          continue
        }
        try {
          const slot = await desk.recover(copy, plugin, project, asNew)
          if (copy.meta.selected) preferred = slot
          opened = true
          if (copy.meta.origin) warnings.push('已按副本恢复。请核对后另存，原文件未覆盖。')
        } catch (e) {
          warnings.push(fail(e, false))
        }
      }
      if (token !== serial.current) return
      if (opened) {
        if (preferred) desk.select(preferred)
        const id = project?.id || ''
        if (!reload || thread.projectId !== id) activate(id)
        setBenchProject(project)
        expand(desk.pane(project).expanded)
        navigate('work')
      } else if (reload) {
        showTools(false)
        navigate('hub')
      }
    } catch (e) {
      warnings.push(fail(e, false))
    } finally {
      setOpening(false)
      if (warnings.length) desk.alert(warnings.join(' '))
    }
  }
  function moreTools() {
    showTools(true)
    navigate('hub')
    if (benchProject)
      void desk
        .load(benchProject)
        .then(refresh)
        .catch((e) => report(fail(e, false)))
  }
  function route(id?: string) {
    const hash = id ? '#chat=' + id : ''
    if (location.hash !== hash)
      history.replaceState(null, '', location.pathname + location.search + hash)
  }
  function activate(id: string, chat?: Conversation, added?: Project) {
    if (id !== projectId) previous.current.set(projectId, thread)
    const next = notebook.visit(id, chat, added)
    if (
      !task.request &&
      !task.draft &&
      !task.queued.length &&
      !task.events.length &&
      next !== task.id
    )
      tasks.current.delete(task.id)
    setPanel(null)
    route(chat && chat.messages.length ? next : undefined)
    navigate(
      space && studySide && id === projectId
        ? 'space'
        : work && id === (benchProject?.id || '') && bench
          ? 'work'
          : 'dialog',
    )
    expand(true)
  }
  async function switchTo(operation: () => Promise<void>) {
    if (locked || switching.current) return
    switching.current = true
    setRestoring(true)
    try {
      await operation()
    } catch (e) {
      setPanel(null)
      report('打开对话失败。' + fail(e, false))
    } finally {
      switching.current = false
      setRestoring(false)
    }
  }
  function visit(id: string, chat?: Conversation, added?: Project) {
    return switchTo(async () => activate(id, chat, added))
  }
  function reset() {
    void visit(projectId)
  }
  function goProject(id: string, added?: Project) {
    if (locked) return
    if (id === projectId) {
      setPanel(null)
      navigate('dialog')
      return
    }
    const prior = previous.current.get(id)
    if (prior && (prior.messages.length || notebook.chats.some((c) => c.id === prior.id)))
      return goChat(prior.id)
    void visit(id, prior, added)
  }
  function goChat(id: string) {
    if (locked) return
    if (id === conversationId) {
      setPanel(null)
      if (!work) navigate('dialog')
      return
    }
    return switchTo(async () => {
      const next = await notebook.restore(id)
      if (next) activate(next.projectId, next)
    })
  }
  useEffect(() => {
    if (notebook.loading || !initialRoute.current) return
    initialRoute.current = false
    const params = new URLSearchParams(location.hash.slice(1))
    const id = params.get('chat')
    const item = notebook.chats.find((c) => c.id === id)
    if (item) {
      void switchTo(async () => {
        const next = await notebook.restore(item.id)
        if (!next) return
        activate(next.projectId, next)
        // A pasted URL can locate a file, never read or run one by itself.
        if (next.projectId && params.get('project') === next.projectId && params.has('file')) {
          const path = params.get('file')!
          showFiles(
            path && params.get('folder') !== '1' ? { path, locate: true } : { path, folder: true },
          )
        }
      })
    } else if (id) report('未在本机找到此会话。')
  }, [notebook.loading])
  useEffect(() => {
    if (messages.length) route(conversationId)
  }, [conversationId, messages.length])
  // Only a genuine reload of this tab can resume its previous workbench.
  // Session storage holds opaque draft IDs, never documents or chat bindings.
  const reloadDesk = useRef(true)
  useEffect(() => {
    if (locked || store.loading || initialRoute.current || switching.current || !reloadDesk.current)
      return
    reloadDesk.current = false
    try {
      const saved = JSON.parse(sessionStorage.getItem('sps/reload-workbench') || '[]')
      sessionStorage.removeItem('sps/reload-workbench')
      const nav = performance.getEntriesByType('navigation')[0] as
        PerformanceNavigationTiming | undefined
      if (nav?.type !== 'reload' || !Array.isArray(saved) || !saved.length) return
      const token = serial.current
      void inventory()
        .then((index) => {
          if (serial.current !== token) return
          const entries = index.items.filter((row) =>
            saved.some((k) => k.id === row.versions[0].meta.id),
          )
          const safe = entries
            .filter((row) => {
              const c = row.versions[0]
              return (
                !row.damaged &&
                !c.meta.origin &&
                saved.some((k) => k.id === c.meta.id && k.revision === c.revision) &&
                latestPlugins.current.some(
                  (p) => p.id === c.meta.plugin && p.generation === c.meta.generation,
                )
              )
            })
            .map((row) => row.versions[0])
          if (entries.length && safe.length !== entries.length) {
            showTools(false)
            navigate('hub')
            desk.alert('工作台有待核对的恢复副本，请选择要打开的版本。')
          } else if (safe.length) void recoverCopies(safe, false, true)
        })
        .catch(() => desk.alert('读取草稿失败，请在工作台首页检查。'))
    } catch {
      /* Manual recovery in the hub also works without tab storage. */
    }
  }, [locked, store.loading, conversationId, store.plugins])
  useEffect(() => {
    if (!reloadDesk.current && !locked && !opening) {
      const slots = work ? desk.visible(benchProject) : []
      for (const slot of slots) slot.draft?.touch()
      try {
        const handles = slots.flatMap((s) =>
          s.draft?.current
            ? [{ id: s.draft.current.meta.id, revision: s.draft.current.revision }]
            : [],
        )
        if (handles.length) sessionStorage.setItem('sps/reload-workbench', JSON.stringify(handles))
        else sessionStorage.removeItem('sps/reload-workbench')
      } catch {
        /* Best effort for automatic tab restoration. */
      }
    }
  })
  function fail(e: unknown, aborted: boolean) {
    return aborted
      ? '本次操作已停止。'
      : e instanceof TypeError
        ? '界面处理回复时出错，请刷新后重试。'
        : e instanceof Error
          ? e.message
          : '请求失败，请重试。'
  }
  const leaving = useRef(false)
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fullscreen(false)
    }
    function leave() {
      leaving.current = true
      for (const run of tasks.current.values()) {
        if (
          run.request &&
          run.attempt &&
          !run.running &&
          !run.approvals.size &&
          !run.locks.size &&
          !run.preparing
        )
          continue
        run.cancel()
        run.disconnect()
      }
    }
    function returned() {
      leaving.current = false
    }
    window.addEventListener('pageshow', returned)
    document.addEventListener('keydown', esc)
    window.addEventListener('pagehide', leave)
    return () => {
      leave()
      document.removeEventListener('keydown', esc)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('pageshow', returned)
    }
  }, [])
  function bottom() {
    follow.current = true
    setAway(false)
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight
  }
  useLayoutEffect(() => {
    bottom()
    const list = stream.current
    if (!list) return
    const resize = new ResizeObserver(() => {
      if (follow.current && tab === 'chat') list.scrollTop = list.scrollHeight
    })
    resize.observe(list)
    if (list.firstElementChild) resize.observe(list.firstElementChild)
    return () => resize.disconnect()
  }, [conversationId, page, tab, side, !!messages.length])
  useLayoutEffect(() => {
    if (follow.current && tab === 'chat') bottom()
  }, [messages, busy, page, tab, side, progress, partial, task.preparing])
  useEffect(() => {
    if (
      !notebook.loading &&
      !restoring &&
      !messages.length &&
      page === 'dialog' &&
      !panel &&
      !window.matchMedia('(pointer:coarse)').matches
    )
      box.current?.focus({ preventScroll: true })
  }, [conversationId, notebook.loading, restoring, page])
  function quote(body: string) {
    const excerpt = body.trim().slice(0, 900)
    const draft = [
      text,
      excerpt
        .split('\n')
        .map((s) => '> ' + s)
        .join('\n') +
        (body.trim().length > 900 ? '…' : '') +
        '\n',
    ]
      .filter(Boolean)
      .join('\n')
    if (draft.length > 2400) {
      report('输入框空间不足，已有草稿已保留。')
      return
    }
    type(draft)
    box.current?.focus()
  }
  function showReplay(item: Replay) {
    if (!settings) {
      setPanel('model')
      return
    }
    setReplay(item)
  }
  async function resend(next: string) {
    if (!settings || locked || !replay || switching.current || task.request)
      throw Error('请等当前任务结束再发送。')
    const branch = await forkChat(conversationId, replay.index, messages.length, settings)
    activate(projectId, branch)
    setReplay(undefined)
    taskFor(branch.id, projectId).queued = [next]
    refresh()
  }
  useEffect(() => {
    if (!task.request && task.queued.length && settings && !locked && !switching.current)
      void submit(task.queued.shift())
  }, [task, locked, !!settings])
  // Only opaque handles live in this tab. A reconnect has no prompt or execution authority.
  const streamKey = 'sps-running/' + conversationId
  useEffect(() => {
    if (!settings || notebook.loading || task.request || !messages.length || switching.current)
      return
    let saved
    try {
      saved = JSON.parse(sessionStorage.getItem(streamKey) || 'null')
    } catch {
      return
    }
    if (!saved?.attempt || !saved.session) return
    const index = messages
      .map((m) => (m.role === 'you' ? m.attempt : undefined))
      .lastIndexOf(saved.attempt)
    if (
      messages[index]?.attempt !== saved.attempt ||
      messages
        .slice(index + 1)
        .some((m) => m.role === 'agent' || m.role === 'error' || m.role === 'boundary')
    ) {
      sessionStorage.removeItem(streamKey)
      return
    }
    void submit(undefined, false, saved)
  }, [
    task,
    settings?.provider,
    settings?.model,
    notebook.loading,
    messages.length,
    streamKey,
    locked,
  ])
  async function submit(
    pending?: string,
    continuation = false,
    reconnect?: { attempt: string; session: string },
  ) {
    const foreground = notebook.isCurrent
    const query = (pending || task.draft).trim()
    if (
      (!query && !reconnect) ||
      task.supplement ||
      (!continuation && (switching.current || notebook.loading))
    )
      return
    if (foreground()) follow.current = true
    if (task.request) {
      if (!task.session || task.request.signal.aborted) return
      const ctrl = (task.supplement = new AbortController())
      refresh()
      try {
        await steer(task.session, query, ctrl.signal)
        ctrl.signal.throwIfAborted()
        void msg({ role: 'you', text: query }, settings)
        type((old) => (old.trim() === query ? '' : old))
      } catch (e) {
        if (!ctrl.signal.aborted) void msg({ role: 'error', text: fail(e, false) })
      } finally {
        if (task.supplement === ctrl) task.supplement = undefined
        refresh()
      }
      return
    }
    if (!settings) {
      if (foreground()) setPanel('model')
      return
    }
    if (!continuation) notebook.hold()
    if (task.idle && Date.now() >= task.idle.expires) task.disconnect()
    else task.clearTimer()
    if (reconnect) task.session = reconnect.session
    task.session ??= crypto.randomUUID()
    const attempt = reconnect?.attempt ?? crypto.randomUUID()
    task.usage = undefined
    task.windowMeter.firstRequest =
      !continuation &&
      (!messages.length || (!!reconnect && messages[0]?.attempt === reconnect.attempt))
    const ctrl = (task.request = new AbortController())
    task.error = ''
    task.completed = false
    if (!pending && !reconnect) task.draft = ''
    if (foreground()) selectTab('chat')
    task.progress = lastThinking.current = nextThinking(lastThinking.current)
    task.inUse.clear()
    if (work && active) task.inUse.add(active.plugin.id)
    refresh()
    const observed = new Map<string, string>()
    let pluginRequested = false
    const handle = async (call: Call): Promise<Receipt> => {
      const p = call.args.plugin
      if (call.tool === 'plugin_call') {
        pluginRequested = true
        if (p) task.inUse.add(p)
      }
      const label = call.tool === 'plugin_discover' ? '查询插件' : p + ' · ' + call.args.operation
      record(label)
      task.running++
      refresh()
      let result: Receipt
      try {
        result = await desk.call(activeProject, call, ctrl.signal, observed, foreground)
      } finally {
        task.running = Math.max(0, task.running - 1)
        refresh()
      }
      if (call.tool === 'plugin_call' && !ctrl.signal.aborted) {
        const note = label + ' · ' + (result.summary || result.code)
        record(note)
        await msg({ role: result.ok ? 'tool' : 'error', text: note })
      }
      return call.tool === 'plugin_call' ? { ...result, board: state() } : result
    }
    let success = false
    try {
      if (!reconnect && !continuation && notebook.different)
        await msg(
          { role: 'boundary', text: '切换至 ' + (settings.model || 'ChatGPT') + ' · 继续当前对话' },
          settings,
        )
      if (!reconnect && !(await msg({ role: 'you', text: query, attempt }, settings))) {
        task.disconnect()
        type(query)
        report('无法保存本机记录，本条指令未发送。')
        return
      }
      ctrl.signal.throwIfAborted()
      if (!task.session) return
      const editing =
        space && studySide && studyTarget
          ? { study: studyTarget.study, page: studyTarget.page, revision: studyTarget.revision }
          : undefined
      if (editing) {
        const link = await request<{ retire: string[] }>(
          { action: 'space', op: 'selectStudy', study: editing.study, chat: conversationId },
          false,
          false,
          ctrl.signal,
        )
        if (link.retire.length) retireTasks(link.retire.filter((id) => id !== conversationId))
        ctrl.signal.throwIfAborted()
      }
      if (!reconnect) {
        try {
          sessionStorage.setItem(streamKey, JSON.stringify({ session: task.session, attempt }))
          task.attempt = attempt
        } catch {
          /* Without tab storage a lost response must be reconciled locally. */
        }
      } else task.progress = '正在接回本轮回复…'
      const answer = await ask(
        {
          ...settings,
          projectId,
          conversationId,
          studyTarget: editing,
          attempt,
          resume: !!reconnect,
        },
        query,
        task.session,
        state(),
        ctrl.signal,
        handle,
        (event) => {
          if (task.request !== ctrl || ctrl.signal.aborted) return
          if (event.kind === 'context') {
            const changed = task.usage?.phase !== event.phase
            task.usage = event
            if (changed && phaseMessage[event.phase]) {
              const text = phaseMessage[event.phase]
              task.record(text)
              if (event.phase !== 'pending') void msg({ role: 'summary', text })
            }
          } else if (event.kind === 'workspace') task.preparing = event.active
          else if (event.kind === 'delta') task.partial += event.text
          else if (event.kind === 'research') {
            bump((v) => v + 1)
            task.record(event.text)
            void msg({
              role: 'tool',
              text: event.text,
              activity: event.warning ? 'research-warning' : 'research',
            })
          } else if (event.kind === 'shell') {
            void msg({ role: 'tool', text: shellTag + event.text })
            task.record(shellTag + event.text)
          } else if (event.kind === 'summary') {
            task.summary = ''
            void msg({ role: 'summary', text: event.text })
          } else if (event.kind === 'summaryDelta') task.summary += event.text
          else if (event.kind === 'commentary') {
            task.partial = ''
            void msg({ role: 'summary', text: event.text })
          } else task.record(event.text)
          if (foreground()) refresh()
        },
        async (event) => {
          if (task.request !== ctrl || ctrl.signal.aborted) return
          if (event.kind === 'registry') {
            observed.delete(event.plugin)
            await store.changed()
            const note = event.label + ' · ' + event.plugin
            record(note)
            await msg({ role: 'tool', text: note })
            refresh()
            return
          }
          if (event.kind === 'released') {
            task.release(event.id)
            refresh()
            return
          }
          if (event.kind === 'reserve') {
            try {
              const release = await desk.reserve(event.details.plugin)
              if (task.request !== ctrl || ctrl.signal.aborted) {
                release()
                return
              }
              task.locks.set(event.id, release)
              return { locked: true }
            } catch {
              return { locked: false }
            }
          }
          if (foreground() && (work || space)) {
            selectTab('chat')
            if (space) expandStudy(true)
            else expand(true)
          }
          return new Promise<object | undefined>((resolve) => {
            task.approvals.set(event.id, { message: event, resolve })
            refresh()
          })
        },
      )
      ctrl.signal.throwIfAborted()
      task.partial = ''
      success = await msg({ role: 'agent', text: answer })
      task.completed = success
      if (foreground())
        task.idle = {
          expires: Date.now() + idleMs,
          timer: window.setTimeout(() => task.disconnect(), idleMs),
        }
    } catch (e) {
      // A navigation can abort fetch before pagehide. Let the old document
      // retire before posting a close/error that would kill its own rejoin.
      if (!ctrl.signal.aborted && task.attempt && !leaving.current)
        await new Promise((resolve) => window.setTimeout(resolve, 300))
      if (leaving.current) return
      if (!reconnect) task.disconnect()
      else task.session = undefined
      const problem = task.compactCancelled ? phaseMessage.cancelled : fail(e, ctrl.signal.aborted)
      await msg({
        role: 'error',
        text: pluginRequested
          ? problem + ' 已发出工作台操作，请先核对现场，避免重复执行。'
          : problem,
      })
      if (!ctrl.signal.aborted && !reconnect && !pluginRequested) type((old) => old || query)
    } finally {
      if (!leaving.current) {
        try {
          sessionStorage.removeItem(streamKey)
        } catch {
          /* Tab storage may be disabled. */
        }
      }
      task.finish()
      const next =
        success && !ctrl.signal.aborted && !leaving.current ? task.queued.shift() : undefined
      if (next) void submit(next, true)
      else {
        // Do not accidentally retry failed queued work on returning to a chat.
        if (task.queued.length) {
          task.draft = [task.draft, ...task.queued].filter(Boolean).join('\n')
          task.queued = []
        }
        if ((!foreground() || !success) && !leaving.current) task.disconnect()
        notebook.release()
      }
      refresh()
    }
  }
  const folder = activeProject?.displayPath || activeProject?.path
  function workbench() {
    showTools(false)
    navigate('hub')
    void store.refresh()
  }
  function model() {
    if (!locked && !busy) setPanel('model')
  }
  const pendingApproval = task.approvals.values().next().value
  const composer = (
    <>
      {pendingApproval && (
        <ApprovalCard
          key={pendingApproval.message.id}
          message={pendingApproval.message}
          count={task.approvals.size}
          answer={(choice) => {
            if (task.request?.signal.aborted || !task.approvals.delete(pendingApproval.message.id))
              return
            pendingApproval.resolve({ choice })
            refresh()
          }}
        />
      )}
      <div className="composer">
        <LabCat
          state={
            pendingApproval
              ? 'waiting_approval'
              : busy
                ? task.running || task.preparing
                  ? 'running'
                  : 'thinking'
                : task.error || messages.at(-1)?.role === 'error'
                  ? 'error'
                  : task.completed
                    ? 'completed'
                    : 'idle'
          }
        />
        {!!queued.length && (
          <button
            className="text"
            onClick={() => {
              type(queued.join('\n'))
              enqueue([])
            }}
          >
            已排队 {queued.length} 条 · 取回编辑
          </button>
        )}
        <textarea
          aria-label="给 Agent 发送消息"
          ref={box}
          disabled={restoring || notebook.loading}
          rows={side || messages.length ? 1 : 2}
          value={text}
          maxLength={2400}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229
            ) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder={
            busy
              ? '引导当前任务，或排队稍后发送…'
              : active
                ? '继续操作 ' + active.plugin.name + '，或直接提问…'
                : '告诉我接下来要做什么'
          }
        />
        <div className="bar">
          <QuickMenu title="项目与工具" icon={<Plus />}>
            <button onClick={openFiles} disabled={!activeProject && locked}>
              <FolderOpen />
              {activeProject ? '浏览项目文件' : '选择项目文件夹'}
            </button>
            {activeProject && (
              <button disabled={!!busy || locked} onClick={() => setPanel('external')}>
                <Folders />
                引用外部资源
              </button>
            )}
            <button onClick={() => market()} disabled={restoring || notebook.loading}>
              <Plugs />
              浏览插件市场
            </button>
          </QuickMenu>
          <ModePicker
            policy={policy}
            disabled={!!busy || locked}
            settings={() => setPanel('permissions')}
          />
          {active && (
            <button className="text" onClick={resumeHere} title={active.snapshot.name}>
              {active.plugin.name}
            </button>
          )}
          {busy && !!text.trim() && (
            <button
              className="text"
              onClick={() => {
                enqueue((q) => [...q, text.trim()])
                type('')
              }}
            >
              排队
            </button>
          )}
          <div className="grow" />
          <ModelPicker
            services={services}
            choice={settings}
            choose={notebook.choose}
            tune={notebook.tune}
            refreshing={notebook.refreshing}
            disabled={locked || !!busy}
            settings={anyBusy ? undefined : model}
          />
          {busy === 'agent' && !!text.trim() && (
            <button
              className="send"
              aria-label="引导本轮"
              title="引导本轮"
              disabled={sending}
              onClick={() => void submit()}
            >
              <ArrowUp weight="bold" />
            </button>
          )}
          {busy ? (
            <button
              className="send stop"
              aria-label="停止"
              title="停止"
              onClick={() => {
                task.cancel()
                refresh()
              }}
            >
              <Square weight="fill" />
            </button>
          ) : (
            <button
              className="send"
              aria-label="发送"
              disabled={!text.trim() || notebook.loading}
              onClick={() => void submit()}
            >
              <ArrowUp weight="bold" />
            </button>
          )}
        </div>
      </div>
      <ContextMeter key={conversationId} reading={windowCount} busy={!!busy} />
    </>
  )
  const prompts = useMemo(() => promptIndices(messages), [messages])
  const chatLog = (
    <>
      <div
        ref={stream}
        className="stream"
        aria-label="对话内容"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 45
          setAway(!follow.current)
        }}
      >
        <div className="stream-content">
          {tab === 'events' ? (
            <div className="log">
              {events.length ? (
                events.map((ev, i) => (
                  <div key={i}>
                    <ClockCounterClockwise />
                    {ev}
                  </div>
                ))
              ) : (
                <p>还没有工作台操作。</p>
              )}
            </div>
          ) : (
            <>
              {messages.map((m, i) =>
                isActivity(m) ? (
                  <Activity key={i} messages={messages} start={i} />
                ) : (
                  <div key={i} className={'msg ' + m.role}>
                    {m.role === 'error' && <WarningCircle />}
                    {m.role === 'agent' ? <Answer text={m.text} /> : <span>{m.text}</span>}
                    {(m.role === 'agent' || m.role === 'you') && (
                      <MessageActions
                        message={m}
                        index={prompts[i]}
                        disabled={locked || !!busy}
                        quote={quote}
                        replay={showReplay}
                      />
                    )}
                  </div>
                ),
              )}

              {!!task.summary && <div className="live-summary">{task.summary}</div>}
              {!!partial && (
                <div className="msg agent">
                  <Answer text={partial} />
                </div>
              )}
              {busy === 'agent' && !partial && !pendingApproval && (
                <div className="thinking" role="status">
                  <CircleNotch className="spin" />
                  {task.preparing ? '正在准备项目文件' : progress}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {away && tab === 'chat' && (
        <div className="bottom-anchor">
          <button title="回到底部" aria-label="回到底部" onClick={bottom}>
            <ArrowDown />
          </button>
        </div>
      )}
    </>
  )
  const navigation = (
    <LibraryList
      projects={notebook.projects}
      chats={notebook.chats}
      projectId={projectId}
      conversationId={page === 'hub' || page === 'market' ? '' : conversationId}
      disabled={locked}
      running={(id) => !!tasks.current.get(id)?.request}
      goChat={goChat}
      create={(id) => visit(id)}
      goProject={goProject}
      add={() => setPanel('project')}
      rename={(c) => {
        setPanel(null)
        rename(c)
      }}
    />
  )
  const pane = (
    <section className="talk" ref={paneRef}>
      {space ? (
        <PaneDivider key="study" pane={paneRef} />
      ) : (
        <PaneDivider
          key={scopeId}
          pane={paneRef}
          restored={layout.width}
          changed={(w) => {
            layout.width = w
          }}
        />
      )}
      <div className="bar talkTop">
        {logo}
        <b>Agent</b>
        <div className="bar tabs" role="group" aria-label="Agent 侧栏">
          <button aria-pressed={tab === 'chat'} onClick={() => selectTab('chat')}>
            对话
          </button>
          <button aria-pressed={tab === 'events'} onClick={() => selectTab('events')}>
            操作记录
          </button>
        </div>
        <div className="grow" />
        <Icon title="本对话研究记录" disabled={locked} onClick={quickResearch}>
          <Notebook />
        </Icon>
        <Icon title="新对话" disabled={locked} onClick={reset}>
          <NotePencil />
        </Icon>
        <Icon title="展开对话" onClick={() => navigate('dialog')}>
          <ArrowsOutSimple />
        </Icon>
        <Icon title="收起 Agent" onClick={() => (space ? expandStudy(false) : expand(false))}>
          <Sidebar />
        </Icon>
      </div>
      <div className="agent-target">
        {space ? (
          <span title={studyTarget?.label}>
            {studyTarget?.label ? '写入目标 · ' + studyTarget.label : '未指定笔记'} ·{' '}
            {activeProject?.name || '独立对话'}
          </span>
        ) : (
          <span title={bench?.snapshot.name}>
            {benchProject?.name || '独立工作台'} · {bench?.plugin.name} · {bench?.snapshot.name}
          </span>
        )}
        <select
          aria-label="协作对话"
          disabled={locked}
          value={notebook.chats.some((c) => c.id === conversationId) ? conversationId : ''}
          onChange={(e) => (e.target.value ? goChat(e.target.value) : reset())}
        >
          <option value="">{activeProject ? '新项目对话' : '新独立对话'}</option>
          {notebook.chats
            .filter((c) => c.projectId === projectId)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
        </select>
      </div>
      {chatLog}
      {tab === 'chat' && <div className="sideBottom">{composer}</div>}
    </section>
  )
  const currentChat = notebook.chats.find((item) => item.id === conversationId)
  const newChat = !messages.length
  return (
    <FileContext.Provider value={fileContext}>
      <div
        className={
          'shell' +
          (work || space ? ' work' : '') +
          (focus ? ' focus' : '') +
          (side ? ' withAgent' : '') +
          (compact ? ' compact' : '')
        }
      >
        {!focus && (
          <nav className="rail">
            <div className="bar brandRow">
              <button className="brand" aria-label="返回对话" onClick={() => navigate('dialog')}>
                {logo}
                <span className="wordmark">Specelys</span>
              </button>
              <div className="grow" />
              {!work && !space && (
                <Icon title={compact ? '展开侧栏' : '折叠侧栏'} onClick={() => collapse(!compact)}>
                  <SidebarSimple />
                </Icon>
              )}
            </div>
            <button
              className={'navItem' + (page === 'dialog' && newChat ? ' active' : '')}
              aria-label="新对话"
              title="新对话"
              onClick={reset}
              disabled={locked}
            >
              <NotePencil />
              <span>新对话</span>
            </button>
            <button
              className={'navItem' + (work || page === 'hub' ? ' active' : '')}
              title="工作台"
              aria-label="工作台"
              onClick={workbench}
            >
              <SquaresFour />
              <span>工作台</span>
            </button>
            <button
              className={'navItem' + (page === 'market' ? ' active' : '')}
              aria-label="插件"
              disabled={restoring || notebook.loading}
              title="插件市场"
              onClick={() => market()}
            >
              <Plugs />
              <span>插件</span>
            </button>
            <button
              className={'navItem' + (space ? ' active' : '')}
              aria-label="研究记录"
              title="研究记录"
              onClick={studyHome}
            >
              <Notebook />
              <span>研究记录</span>
            </button>
            <button
              className="navItem library-menu"
              aria-label="项目与历史"
              title="项目与历史"
              disabled={locked}
              onClick={() => setPanel('library')}
            >
              <Folders />
            </button>
            {!work && !space && navigation}
            <div className="grow" />
            <button
              className="navItem"
              title="帮助"
              aria-label="帮助"
              onClick={() => setPanel('help')}
            >
              <Question />
              <span>帮助</span>
            </button>
            <button
              className="navItem"
              title="设置"
              aria-label="设置"
              disabled={locked || anyBusy}
              onClick={model}
            >
              <GearSix />
              <span>设置</span>
            </button>
          </nav>
        )}
        {page === 'market' ? (
          <Suspense fallback={null}>
            <Marketplace
              {...store}
              project={
                previousPage.current === 'work' || (previousPage.current === 'hub' && tools)
                  ? benchProject
                  : undefined
              }
              onImport={async (file, scope, digest, disabled, replace) => {
                if (!replace) return store.onImport(file,scope,digest,disabled)
                try {
                  const release = await desk.reserve(replace.plugin)
                  try { return await store.onImport(file,scope,digest,disabled,replace) }
                  finally { release() }
                } catch(e) { report(fail(e,false)); return false }
              }}
              onAction={async (id, action, scope, digest, disabled) => {
                try {
                  if (action === 'all') return await store.onAction(id, action)
                  return await desk.manage(id, () =>
                    store.onAction(id, action, scope, digest, disabled),
                  )
                } catch (e) {
                  report(fail(e, false))
                  return false
                }
              }}
              onOpen={(plugin) =>
                void enterBench(
                  previousPage.current === 'work' || (previousPage.current === 'hub' && tools)
                    ? benchProject
                    : undefined,
                  plugin,
                )
              }
              initialId={marketId}
              onBack={() =>
                navigate(previousPage.current === 'work' && !bench ? 'hub' : previousPage.current)
              }
            />
          </Suspense>
        ) : page === 'hub' ? (
          <Workbench
            recover={(copies, asNew) => void recoverCopies(copies, asNew)}
            plugins={store.plugins}
            projects={notebook.projects}
            tools={tools}
            loading={store.loading || locked || opening}
            error={store.error || error}
            desk={desk}
            project={tools ? benchProject : undefined}
            choose={() => setPanel('project')}
            enter={(project) => void enterBench(project)}
            start={(plugin, project, doc) => void enterBench(project, plugin, doc)}
            resume={(plugin, project) => void enterBench(project, plugin)}
            market={market}
            back={() =>
              tools
                ? bench
                  ? void enterBench(benchProject, bench.plugin)
                  : workbench()
                : navigate('dialog')
            }
          />
        ) : !work && !space ? (
          <div className={'home' + (newChat ? ' welcome' : '')}>
            {newChat && <LabPaper />}
            <div className="bar homeTop">
              <ProjectMenu
                project={activeProject}
                projects={notebook.projects}
                disabled={locked}
                visit={goProject}
                create={reset}
                add={() => setPanel('project')}
                files={openFiles}
              />
              {currentChat && (
                <>
                  <span className="slash">/</span>
                  <button
                    className="chat-title"
                    aria-label="重命名对话"
                    title={currentChat.title}
                    disabled={locked}
                    onClick={() => rename(currentChat)}
                  >
                    <b>{currentChat.title}</b>
                    <PencilSimple />
                  </button>
                </>
              )}
              <div className="grow" />
              {currentChat && (
                <QuickMenu title="更多操作" icon={<DotsThree weight="bold" />}>
                  <button disabled={locked} onClick={() => rename(currentChat)}>
                    <PencilSimple />
                    重命名对话
                  </button>
                  <button onClick={() => setPanel('help')}>
                    <Question />
                    帮助
                  </button>
                </QuickMenu>
              )}
              {active && (
                <button className="resume" onClick={resumeHere}>
                  <PluginIcon plugin={active.plugin} compact />
                  {active.plugin.name}
                  <ArrowRight />
                </button>
              )}
              {activeProject && (
                <Icon
                  title="项目文件"
                  onClick={target ? () => showFiles(undefined) : openFiles}
                  selected={!!target}
                >
                  <FolderSimple />
                </Icon>
              )}
            </div>
            <section className="column">
              {newChat ? (
                <div className="greeting">
                  <h1>
                    {activeProject ? (
                      <>
                        我们要在 <span title={activeProject.path}>{activeProject.name}</span>{' '}
                        中做什么？
                      </>
                    ) : (
                      '我们要做什么？'
                    )}
                  </h1>
                </div>
              ) : (
                chatLog
              )}
              {(error || store.error) && <div role="alert">{error || store.error}</div>}
              <div className="entry">
                {composer}
                <div className="entry-context">
                  <button
                    title={folder || '选择项目文件夹'}
                    onClick={openFiles}
                    disabled={!activeProject && locked}
                  >
                    <FolderOpen />
                    <span>{activeProject?.name || '选择项目文件夹'}</span>
                  </button>
                  <button
                    onClick={quickResearch}
                    aria-label="本对话研究记录"
                    disabled={locked}
                    title="研究记录"
                  >
                    <Notebook />
                    研究记录
                  </button>
                </div>
              </div>
            </section>
          </div>
        ) : null}
        {loadedSpace && (
          <Suspense fallback={null}>
            <ResearchSpace
              active={space}
              side={studySide}
              expand={expandStudy}
              retire={retireTasks}
              version={researchVersion}
              target={setStudyTarget}
              chat={thread}
              projects={notebook.projects}
              chats={notebook.chats}
              choice={settings}
              state={state}
              back={() => navigate('dialog')}
              quick={quickResearch}
            />
          </Suspense>
        )}
        <Frames
          desk={desk}
          project={benchProject}
          visible={work}
          focus={focus}
          fullscreen={fullscreen}
          side={side}
          expand={expand}
          back={() => navigate('dialog')}
          hub={moreTools}
          home={workbench}
          library={() => setPanel('library')}
        />
        {side && pane}
        {target && activeProject && !focus && (page === 'dialog' || work) && (
          <Suspense
            fallback={
              <span className="save-error" role="status">
                正在打开项目文件…
              </span>
            }
          >
            <ProjectFiles
              key={projectId}
              target={target}
              project={activeProject}
              open={showFiles}
              close={() => showFiles(undefined)}
            />
          </Suspense>
        )}
        {renaming && (
          <RenameDialog chat={renaming} save={notebook.rename} close={() => rename(undefined)} />
        )}
        {replay && (
          <ReplayDialog
            item={replay}
            messages={messages}
            model={responseLabel}
            close={() => setReplay(undefined)}
            send={resend}
          />
        )}

        {desk.prompt && (
          <Decision projects={notebook.projects} key={desk.prompt.id} prompt={desk.prompt} />
        )}
        {(work || space || page === 'market') && error && (
          <div role="alert" className="save-error">
            {error}
            <Icon title="关闭提示" onClick={() => report('')}>
              <X />
            </Icon>
          </div>
        )}
        {deskIssue && (
          <div role="alert" className="save-error">
            {deskIssue}
            <Icon title="关闭提示" onClick={() => notifyDesk('')}>
              <X />
            </Icon>
          </div>
        )}
        {notebook.issue && (
          <div role="alert" className="save-error">
            {notebook.issue}
            <Icon title="关闭提示" onClick={notebook.dismiss}>
              <X />
            </Icon>
          </div>
        )}
        {panel === 'external' && (
          <ProjectDialog
            close={() => setPanel(null)}
            reference={{
              projects: notebook.projects.filter((p) => p.id !== projectId),
              select: (path) => {
                if (/[\r\n"“”「」]/.test(path) || path.length + text.length + 4 > 2400)
                  throw Error('路径过长或含有引号，请选择其他位置。')
                type((text ? text + ' ' : '') + '"' + path + '" ')
                setPanel(null)
                requestAnimationFrame(() => box.current?.focus())
              },
            }}
          />
        )}
        {panel === 'project' && (
          <ProjectDialog
            close={() => setPanel(null)}
            added={(p) => {
              setPanel(null)
              if (page === 'hub') void enterBench(p)
              else goProject(p.id, p)
            }}
          />
        )}
        {panel === 'library' && (
          <Dialog title="项目与历史" close={() => setPanel(null)}>
            {navigation}
          </Dialog>
        )}
        {panel === 'research' && (
          <Suspense fallback={null}>
            <Research
              chat={thread}
              projects={notebook.projects}
              chats={notebook.chats}
              choice={settings}
              state={state}
              running={anyBusy}
              close={() => setPanel(null)}
              changed={(ids, nextProject) => {
                bump((v) => v + 1)
                for (const id of ids) {
                  const activeTurn = tasks.current.get(id)
                  if (!activeTurn) continue
                  if (activeTurn.queued.length)
                    activeTurn.draft = [activeTurn.draft, ...activeTurn.queued]
                      .filter(Boolean)
                      .join('\n')
                  activeTurn.windowMeter = {}
                  activeTurn.cancel()
                  activeTurn.disconnect()
                }
                if (nextProject !== projectId) {
                  previous.current.delete(projectId)
                  notebook.move(nextProject)
                  setPanel(null)
                  navigate('dialog')
                }
                void notebook.refreshChats()
                refresh()
              }}
            />
          </Suspense>
        )}
        {panel === 'help' && <Help close={() => setPanel(null)} folder={folder} />}
        {panel === 'permissions' && (
          <Dialog title="管理权限" close={() => setPanel(null)}>
            <PermissionPanel policy={policy} project={activeProject?.name || '独立对话'} />
          </Dialog>
        )}
        {panel === 'model' && (
          <Suspense fallback={null}>
            <ModelPanel
              permissions={
                <PermissionPanel policy={policy} project={activeProject?.name || '独立对话'} />
              }
              services={services}
              preferred={settings?.provider}
              storage={notebook.storage}
              close={() => setPanel(null)}
              changed={(...args) => {
                for (const t of tasks.current.values()) t.windowMeter = {}
                notebook.changed(...args)
              }}
            />
          </Suspense>
        )}
      </div>
    </FileContext.Provider>
  )
}
loadAppearance()
createRoot(document.getElementById('root')!).render(<App />)

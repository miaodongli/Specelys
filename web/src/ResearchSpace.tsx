import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowClockwise,
  Archive,
  BookOpen,
  Check,
  ClockCounterClockwise,
  FileText,
  Folder,
  FolderOpen,
  GearSix,
  LinkSimple,
  ListChecks,
  NotePencil,
  Plus,
  Sidebar,
  SidebarSimple,
  TreeStructure,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { LabCat } from './brand/LabCat'
import { request, type Choice, type Conversation, type Project, type Summary } from './library'
import type { Control } from './session'
import { StudyRecords, NoteLinks } from './StudyRecords'
import { stamp, type Index, type PageResponse, type Target, type Draft, type Page } from './space'
import './space.css'
const NoteEditor = lazy(() => import('./NoteEditor'))
type View = 'recent' | 'page' | 'records' | 'review' | 'archive' | 'links'
type Props = {
  chat: Conversation
  projects: Project[]
  chats: Summary[]
  choice?: Choice
  state: () => Control
  version: number
  active: boolean
  side: boolean
  expand: (next: boolean) => void
  target: (next?: Target) => void
  retire: (ids: string[]) => void
  back: () => void
  quick: () => void
}
const message = (e: unknown) => (e instanceof Error ? e.message : '操作未完成，请稍后重试。')
const initial: Index = {
  studies: [],
  projects: [],
  chats: [],
  notes: [],
  pages: [],
  documents: [],
  connected: false,
  current: null,
  changes: [],
}

export default function ResearchSpace({
  chat,
  projects,
  chats,
  choice,
  state,
  active,
  side,
  expand,
  retire,
  back,
  quick,
  version,
  target,
}: Props) {
  const [info, show] = useState<Index>(initial)
  const [study, select] = useState('')
  const [tree, toggle] = useState(() => window.innerWidth > 810)
  const [view, go] = useState<View>('recent')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [form, dialog] = useState<
    'new' | 'rename' | 'history' | 'archive' | 'move' | 'discard' | undefined
  >()
  const [draft, set] = useState<Draft>()
  const [dirty, mark] = useState(false)
  const [saved, update] = useState<PageResponse>()
  const [query, filter] = useState('')
  const [matches, match] = useState<Page[]>()
  const [newer, changed] = useState(false)
  const [folded, fold] = useState<string[]>([])
  const [editorKey, restart] = useState(0)
  const next = useRef<() => void>(undefined)
  const loading = useRef(0)
  const reading = useRef(0)
  const current = info.studies.find((t) => t.id === study)
  const readOnly = !!current?.archived || !!draft?.archived
  const ref = useRef({ dirty, study, draft })
  ref.current = { dirty, study, draft }
  const fetchLocal = <T,>(op: string, args: object = {}) =>
    request<T>({
      action: 'space',
      op,
      study,
      chat: chat.id,
      provider: choice?.provider,
      model: choice?.model,
      state: state(),
      ...args,
    })
  function move(view: View) {
    go(view)
    if (innerWidth <= 810) toggle(false)
  }
  function replace(data?: PageResponse) {
    reading.current++
    set(data?.page)
    update(data)
    mark(false)
    changed(false)
    restart((x) => x + 1)
  }
  function guard(fn: () => void) {
    if (busy) return
    if (dirty) {
      next.current = fn
      dialog('discard')
    } else fn()
  }
  async function openPage(id: string, revision?: number) {
    const n = ++reading.current
    try {
      const data = await fetchLocal<PageResponse>('page', { id, revision })
      if (n !== reading.current || ref.current.study !== study) return
      replace(data)
      move('page')
      fail('')
    } catch (e) {
      fail(message(e))
    }
  }
  function choose(id: string) {
    guard(() => {
      replace()
      select(id)
      filter('')
      move('recent')
      fail('')
    })
  }
  async function refresh(prefer?: string, follow = false) {
    const n = ++loading.current
    try {
      let id = prefer ?? study
      let data = await fetchLocal<Index>('list', { study: id })
      if (n !== loading.current) return
      const wanted =
        (follow && data.current && !ref.current.dirty ? data.current : id) ||
        data.current ||
        data.studies.find((t) => !t.archived)?.id ||
        data.studies[0]?.id ||
        ''
      if (wanted !== id) {
        id = wanted
        data = await fetchLocal<Index>('list', { study: id })
        if (n !== loading.current) return
      }
      if (id !== ref.current.study) {
        if (ref.current.dirty) return
        replace()
        select(id)
        go('recent')
      }
      show(data)
      const now = ref.current.draft
      if (now?.id && id === study) {
        const header = data.pages.find((row) => row.id === now.id)
        if (header && (header.revision !== now.revision || header.archived !== now.archived)) {
          if (ref.current.dirty) changed(true)
          else if (view === 'page') await openPage(now.id)
        }
      }
    } catch (e) {
      if (n === loading.current) fail(message(e))
    }
  }
  useEffect(() => {
    if (!active) return
    const focus = () => void refresh()
    const channel = new BroadcastChannel('sps-library')
    channel.onmessage = focus
    window.addEventListener('focus', focus)
    void refresh()
    return () => {
      channel.close()
      window.removeEventListener('focus', focus)
      loading.current++
    }
  }, [active, study, chat.id, choice?.provider, choice?.model, view])
  useEffect(() => {
    if (active && version) void refresh(undefined, true)
  }, [version])
  useEffect(() => {
    if (!active || !query.trim() || !study) {
      match(undefined)
      return
    }
    let live = true
    const timer = setTimeout(() => {
      void fetchLocal<Index>('list', { query: query.trim() }).then(
        (data) => {
          if (live) match(data.pages)
        },
        (e) => {
          if (live) fail(message(e))
        },
      )
    }, 180)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, study, info, active])
  useEffect(() => {
    if (!dirty) return
    function guard(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  useEffect(() => {
    if (
      !active ||
      !side ||
      !study ||
      current?.archived ||
      dirty ||
      draft?.archived ||
      newer ||
      !current ||
      (view === 'page' &&
        (!draft?.id || draft.revision !== info.pages.find((p) => p.id === draft.id)?.revision))
    )
      target()
    else
      target({
        study,
        page: view === 'page' ? draft?.id : undefined,
        revision: view === 'page' ? draft?.revision : undefined,
        label: [current?.name, view === 'page' ? draft?.title : ''].filter(Boolean).join(' / '),
      })
    return () => target()
  }, [
    active,
    side,
    study,
    view,
    draft?.id,
    draft?.revision,
    dirty,
    newer,
    current?.name,
    current?.archived,
    draft?.archived,
    chat.id,
    info.pages,
  ])
  async function edit(
    op: string,
    args: object = {},
    after?: (r: { id: string; revision?: number }) => Promise<void> | void,
  ) {
    if (busy) return false
    fail('')
    wait(true)
    try {
      const result = await fetchLocal<{ id: string; retire: string[]; revision?: number }>(op, args)
      if (result.retire?.length) retire(result.retire)
      const channel = new BroadcastChannel('sps-library')
      channel.postMessage('changed')
      channel.close()
      if (after) await after(result)
      if (op !== 'createStudy') await refresh()
      return true
    } catch (e) {
      fail(message(e))
      return false
    } finally {
      wait(false)
    }
  }
  function newPage(parent?: string) {
    guard(() => {
      replace()
      set({
        study,
        id: '',
        parent: parent || null,
        revision: 0,
        title: '',
        author: 'manual',
        archived: 0,
        updated: 0,
        chat: null,
        body: { type: 'doc', content: [{ type: 'paragraph' }] },
        links: [],
      })
      move('page')
    })
  }
  function write(patch: Partial<Draft>) {
    mark(true)
    set((d) => d && { ...d, ...patch })
  }
  async function save(copy = false) {
    if (!draft || busy || readOnly) return false
    if (!draft.title.trim()) {
      fail('请先给笔记起个标题。')
      return false
    }
    const data = {
      ...draft,
      id: copy ? undefined : draft.id || undefined,
      title: copy ? draft.title + '（副本）' : draft.title,
    }
    return edit('savePage', data, async (r) => {
      if (ref.current.draft !== draft) {
        changed(true)
        fail('保存期间有新编辑，请核对版本，当前草稿已保留。')
        return
      }
      await openPage(r.id)
    })
  }
  function treeRows(parent: string | null, depth = 0): React.ReactNode {
    if (depth > 48) return null
    return info.pages
      .filter(
        (p) =>
          !p.archived &&
          (p.parent === parent ||
            (!parent && !info.pages.some((q) => q.id === p.parent && !q.archived))),
      )
      .map((p) => {
        const hasKids = info.pages.some((q) => q.parent === p.id && !q.archived)
        const closed = folded.includes(p.id)
        return (
          <div key={p.id}>
            <div
              className="study-row"
              data-active={view === 'page' && draft?.id === p.id}
              style={{ paddingInlineStart: Math.min(depth, 5) * 13 }}
            >
              {hasKids ? (
                <button
                  title={closed ? '展开子页面' : '折叠子页面'}
                  aria-expanded={!closed}
                  onClick={() =>
                    fold(closed ? folded.filter((id) => id !== p.id) : [...folded, p.id])
                  }
                >
                  {closed ? <Folder /> : <FolderOpen />}
                </button>
              ) : (
                <FileText />
              )}
              <button title={p.title} onClick={() => guard(() => void openPage(p.id))}>
                {p.title}
              </button>
              {!current?.archived && (
                <button title="新建子页面" onClick={() => newPage(p.id)}>
                  <Plus />
                </button>
              )}
            </div>
            {!closed && treeRows(p.id, depth + 1)}
          </div>
        )
      })
  }
  const nav = (key: View, icon: React.ReactNode, title: string) => (
    <button
      disabled={busy}
      aria-pressed={view === key}
      onClick={() =>
        guard(() => {
          replace()
          move(key)
        })
      }
    >
      {icon}
      {title}
    </button>
  )
  const blank = !current
  const settings = view === 'links'
  const pending = view === 'review'
  const header = draft?.id && info.pages.find((p) => p.id === draft.id)
  const older = !!header && header.revision !== draft?.revision
  return (
    <section
      className="study-space"
      hidden={!active}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          if (dirty) void save()
        }
      }}
    >
      <div className="bar study-top">
        <button className="icon" title="回到对话" aria-label="回到对话" onClick={back}>
          <ArrowLeft />
        </button>
        <button
          className="icon"
          title="课题目录"
          aria-label="课题目录"
          aria-expanded={tree}
          onClick={() => toggle(!tree)}
        >
          <SidebarSimple />
        </button>
        <strong>研究记录</strong>
        {current && (
          <>
            <span>/</span>
            <span className="study-path">{current.name}</span>
          </>
        )}
        <div className="grow" />
        <button
          className="icon"
          title="刷新研究空间"
          aria-label="刷新研究空间"
          onClick={() => void refresh()}
        >
          <ArrowClockwise />
        </button>
        {!!chat.messages.length && (
          <button className="text study-quick" onClick={quick}>
            本对话记录
          </button>
        )}
        {!side && (
          <button className="outline" onClick={() => expand(true)}>
            <Sidebar />
            展开 Agent
          </button>
        )}
      </div>
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => fail('')}>关闭提示</button>
        </div>
      )}
      <div className="study-layout" inert={busy} aria-busy={busy}>
        {tree && (
          <aside className="study-tree" aria-label="课题目录">
            <div className="bar">
              <h2>我的课题</h2>
              <div className="grow" />
              <button
                className="icon"
                aria-label="创建课题"
                title="创建课题"
                onClick={() => guard(() => dialog('new'))}
              >
                <Plus />
              </button>
            </div>
            <select
              aria-label="选择课题"
              value={study}
              disabled={busy || !info.studies.length}
              onChange={(e) => choose(e.target.value)}
            >
              {!info.studies.length && <option value="">尚未创建课题</option>}
              {info.studies.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.archived ? '归档 · ' : ''}
                  {t.name}
                </option>
              ))}
            </select>
            {current && (
              <>
                <input
                  type="search"
                  aria-label="检索课题"
                  placeholder="搜索笔记和记录"
                  maxLength={160}
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
                <nav aria-label="课题视图">
                  {nav('recent', <ClockCounterClockwise />, '最近编辑')}
                  {nav('records', <BookOpen />, '结构化记录')}
                  {nav('review', <ListChecks />, '待复核')}
                  {nav('archive', <Archive />, '已归档')}
                  {nav('links', <GearSix />, '课题管理')}
                </nav>
                <div className="bar">
                  <h2>笔记与页面</h2>
                  <div className="grow" />
                  {!current.archived && (
                    <button
                      className="icon"
                      aria-label="新建笔记"
                      title="新建笔记"
                      onClick={() => newPage()}
                    >
                      <Plus />
                    </button>
                  )}
                </div>
                {query.trim() ? (
                  <>
                    {(matches || []).map((p) => (
                      <button
                        className="study-result"
                        key={p.id}
                        onClick={() => guard(() => void openPage(p.id))}
                      >
                        {p.title}
                      </button>
                    ))}
                    {info.notes
                      .filter((n) => n.text.toLowerCase().includes(query.trim().toLowerCase()))
                      .map((n) => (
                        <button
                          className="study-result"
                          key={n.id}
                          onClick={() =>
                            guard(() => {
                              replace()
                              move('records')
                            })
                          }
                        >
                          {n.text}
                        </button>
                      ))}
                  </>
                ) : (
                  treeRows(null)
                )}
              </>
            )}
          </aside>
        )}
        <main className="study-main" key={view + study + (draft?.id || '')}>
          <article>
            {blank ? (
              <div className="study-empty">
                <LabCat state="idle" />
                <h1>从一个课题开始</h1>
                <p>把研究笔记、条件和依据放在一起。可以先写笔记，稍后再关联项目和对话。</p>
                <button className="primary" onClick={() => dialog('new')}>
                  <Plus />
                  新建课题
                </button>
              </div>
            ) : (
              <>
                {!!current.archived && (
                  <div className="study-notice">
                    这个课题已归档。
                    <button
                      className="outline"
                      onClick={() => void edit('archiveStudy', { archived: false })}
                    >
                      恢复课题
                    </button>
                  </div>
                )}
                {(view === 'records' || pending) && (
                  <StudyRecords
                    info={info}
                    edit={edit}
                    projects={projects}
                    chats={chats}
                    model={choice?.model || 'ChatGPT'}
                    readOnly={!!current.archived}
                    review={pending}
                    filter={query}
                  />
                )}
                {(view === 'recent' || view === 'archive') && (
                  <>
                    <div className="bar">
                      <h1>{view === 'recent' ? current.name : '已归档的页面'}</h1>
                      <div className="grow" />
                      {!current.archived && view === 'recent' && (
                        <button className="outline" onClick={() => newPage()}>
                          <NotePencil />
                          写笔记
                        </button>
                      )}
                    </div>
                    <div className="study-caption">
                      {view === 'recent' ? '最近编辑' : '归档后保留所有修订'}
                    </div>
                    {(query.trim() ? matches || [] : info.pages)
                      .filter((p) => !!p.archived === (view === 'archive'))
                      .map((p) => (
                        <button
                          className="study-page-link"
                          key={p.id}
                          onClick={() => void openPage(p.id)}
                        >
                          <FileText />
                          <span>{p.title}</span>
                          <small>
                            {p.author === 'model' ? 'SPS' : '研究者'} · {stamp(p.updated)}
                          </small>
                        </button>
                      ))}
                    {!info.pages.some((p) => !!p.archived === (view === 'archive')) && (
                      <p className="study-caption">
                        {view === 'recent'
                          ? '还没有笔记。可以新建页面，也可以直接记录一条研究条件。'
                          : '没有已归档的页面。'}
                      </p>
                    )}
                    {view === 'recent' && (
                      <button className="text study-manage" onClick={() => move('links')}>
                        <LinkSimple />
                        管理关联项目和对话
                      </button>
                    )}
                  </>
                )}
                {settings && (
                  <>
                    <h1>课题管理</h1>
                    <div className="bar study-buttons">
                      <strong>{current.name}</strong>
                      {!current.archived && (
                        <>
                          <button className="outline" onClick={() => dialog('rename')}>
                            重命名
                          </button>
                          <button className="outline" onClick={() => dialog('archive')}>
                            归档课题
                          </button>
                        </>
                      )}
                    </div>
                    <p className="study-caption">
                      关联只用于整理资料。文件访问和模型引用需要单独授权。
                    </p>
                    <fieldset className="study-form" disabled={busy || !!current.archived}>
                      <h3>关联项目</h3>
                      {!projects.length && <small>添加项目后即可关联。</small>}
                      {projects.map((p) => (
                        <label key={p.id} className="study-check">
                          <input
                            type="checkbox"
                            checked={info.projects.includes(p.id)}
                            onChange={(e) =>
                              void edit('linkProject', { project: p.id, linked: e.target.checked })
                            }
                          />
                          {p.name}
                        </label>
                      ))}
                      <h3>关联对话</h3>
                      {!chats.length && <small>发出第一条消息后即可关联对话。</small>}
                      {chats.map((c) => (
                        <div className="bar" key={c.id}>
                          <label className="study-check">
                            <input
                              type="checkbox"
                              checked={info.chats.includes(c.id)}
                              onChange={(e) =>
                                void edit('linkChat', { chat: c.id, linked: e.target.checked })
                              }
                            />
                            {c.title}
                          </label>
                          {c.id === chat.id &&
                            (info.current === study ? (
                              <small>当前工作课题</small>
                            ) : (
                              <button
                                className="outline"
                                onClick={() => void edit('selectStudy', { chat: c.id })}
                              >
                                设为工作课题
                              </button>
                            ))}
                        </div>
                      ))}
                    </fieldset>
                  </>
                )}
                {view === 'page' && draft && (
                  <>
                    <div className="bar doc-actions">
                      <span>
                        {dirty
                          ? '有未保存的编辑'
                          : draft.id
                            ? '修订 ' +
                              draft.revision +
                              ' · ' +
                              (draft.author === 'model' ? 'SPS' : '研究者')
                            : '新笔记'}
                      </span>
                      <div className="grow" />
                      {!!draft.id && (
                        <>
                          {!readOnly && (
                            <button
                              disabled={busy}
                              title="新建子页面"
                              aria-label="添加子页面"
                              className="icon"
                              onClick={() => newPage(draft.id)}
                            >
                              <FileText />
                            </button>
                          )}
                          {!readOnly && (
                            <button
                              title="移动页面"
                              className="icon"
                              onClick={() => dialog('move')}
                            >
                              <TreeStructure />
                            </button>
                          )}
                          <button
                            title="修订历史"
                            aria-label="修订历史"
                            className="icon"
                            onClick={() => dialog('history')}
                          >
                            <ClockCounterClockwise />
                          </button>
                          {!current.archived && (
                            <button
                              className="icon"
                              disabled={dirty || busy || older}
                              title={draft.archived ? '恢复页面' : '归档页面'}
                              onClick={() =>
                                void edit('archivePage', {
                                  id: draft.id,
                                  revision: draft.revision,
                                  archived: !draft.archived,
                                })
                              }
                            >
                              <Archive />
                            </button>
                          )}
                        </>
                      )}
                      {!readOnly && (
                        <button
                          className="primary"
                          disabled={busy || (!dirty && !older)}
                          onClick={() => void save(older || newer)}
                        >
                          <Check />
                          {older || newer ? '另存为新页' : '保存笔记'}
                        </button>
                      )}
                    </div>
                    {(newer || older) && (
                      <p className="study-notice">
                        正在查看较早的修订。可另存为新页，或
                        <button onClick={() => guard(() => void openPage(draft.id))}>
                          查看最新版
                        </button>
                        。
                      </p>
                    )}
                    <input
                      className="note-title"
                      aria-label="笔记标题"
                      placeholder="笔记标题"
                      value={draft.title}
                      maxLength={150}
                      readOnly={readOnly}
                      autoFocus={!draft.id}
                      onChange={(e) => write({ title: e.target.value })}
                    />
                    <NoteLinks
                      info={info}
                      page={draft}
                      readOnly={readOnly}
                      change={(links) => write({ links })}
                      open={(id) => guard(() => void openPage(id))}
                    />
                    <Suspense fallback={<p>打开编辑器…</p>}>
                      <NoteEditor
                        key={editorKey}
                        body={draft.body}
                        locked={readOnly}
                        change={(body) => write({ body })}
                      />
                    </Suspense>
                    {saved?.mentions.map((n) => (
                      <p key={n.note} className="study-caption">
                        修订 {n.revision} 被引用 ·{' '}
                        {info.notes.find((row) => row.id === n.note)?.text}
                      </p>
                    ))}
                  </>
                )}
              </>
            )}
          </article>
        </main>
      </div>
      {(form === 'new' || form === 'rename') && (
        <Dialog title={form === 'new' ? '新建课题' : '重命名课题'} close={() => dialog(undefined)}>
          <form
            className="study-form"
            onSubmit={(e) => {
              e.preventDefault()
              const name = new FormData(e.currentTarget).get('name')
              void edit(form === 'new' ? 'createStudy' : 'renameStudy', { name }, async (r) => {
                dialog(undefined)
                if (r.id) {
                  replace()
                  select(r.id)
                  go('recent')
                  filter('')
                }
              })
            }}
          >
            <label>
              课题名称
              <input
                name="name"
                autoFocus
                maxLength={100}
                defaultValue={form === 'rename' ? current?.name : ''}
                required
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {form === 'new' ? '创建' : '保存名称'}
            </button>
          </form>
        </Dialog>
      )}
      {form === 'archive' && (
        <Dialog title="归档课题" close={() => dialog(undefined)}>
          <p>保留全部记录和历史版本，暂停此课题的引用和相关任务。</p>
          <button
            className="primary"
            onClick={() => void edit('archiveStudy', { archived: true }, () => dialog(undefined))}
          >
            确认归档
          </button>
        </Dialog>
      )}
      {form === 'move' && draft && (
        <Dialog title="移动页面" close={() => dialog(undefined)}>
          <div className="study-form">
            <label>
              上级页面
              <select
                value={draft.parent || ''}
                onChange={(e) => {
                  write({ parent: e.target.value || null })
                  dialog(undefined)
                }}
              >
                <option value="">课题根目录</option>
                {info.pages
                  .filter((p) => p.id !== draft.id && !p.archived)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
              </select>
            </label>
          </div>
        </Dialog>
      )}
      {form === 'history' && draft && (
        <Dialog title="修订历史" close={() => dialog(undefined)}>
          <div className="study-form">
            {saved?.history.map((h) => (
              <button
                className="study-page-link"
                key={h.revision}
                onClick={() => {
                  dialog(undefined)
                  guard(() => void openPage(draft.id, h.revision))
                }}
              >
                修订 {h.revision} · {h.title}
                <small>
                  {h.author === 'model' ? 'SPS' : '研究者'} · {stamp(h.created)}
                </small>
              </button>
            ))}
          </div>
        </Dialog>
      )}
      {form === 'discard' && (
        <Dialog title="笔记尚未保存" close={() => dialog(undefined)}>
          <p>继续切换将放弃当前页面的编辑。</p>
          <div className="mp-confirm">
            <button className="outline" onClick={() => dialog(undefined)}>
              取消
            </button>
            <button
              className="outline"
              onClick={() => {
                dialog(undefined)
                replace()
                next.current?.()
              }}
            >
              放弃编辑
            </button>
            <button
              className="primary"
              onClick={() => {
                dialog(undefined)
                void save(newer || older).then((ok) => {
                  if (ok) next.current?.()
                })
              }}
            >
              保存并继续
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}

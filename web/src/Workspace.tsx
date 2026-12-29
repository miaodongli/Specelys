import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  CaretDown,
  CaretRight,
  ChatTeardropText,
  Desktop,
  FolderOpen,
  FolderPlus,
  FolderSimple,
  FolderSimplePlus,
  NotePencil,
  PencilSimple,
  HardDrives,
  HouseSimple,
  TerminalWindow,
  X,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { addProject, createFolder, folders, type Project, type Summary } from './library'

export function ProjectDialog({
  added,
  destination,
  reference,
  close,
}: {
  added?: (p: Project) => void
  destination?: (folder: string) => void
  reference?: { projects: Project[]; select: (path: string) => void }
  close: () => void
}) {
  const [location, update] = useState<Awaited<ReturnType<typeof folders>>>()
  const [path, type] = useState('')
  const [busy, setBusy] = useState<'browse' | 'save' | 'create' | null>(null)
  const [error, fail] = useState('')
  const [name, setName] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const trail = useRef<HTMLDivElement>(null)
  const inside = !!location?.path
  const changed = path.trim() !== location?.displayPath
  const canChoose = path.trim() && (reference || changed || location?.canUse)
  const drives = location?.roots.filter((r) => r.kind === 'drive') || []
  const places = location?.roots.filter((r) => r.kind !== 'drive') || []
  useEffect(() => {
    if (field.current) field.current.scrollLeft = field.current.scrollWidth
    if (trail.current) trail.current.scrollLeft = trail.current.scrollWidth
  }, [location])
  async function browse(target?: string, folder?: string) {
    setBusy(folder ? 'create' : 'browse')
    fail('')
    try {
      const next = folder && target ? await createFolder(target, folder) : await folders(target)
      update(next)
      // The first location list may finish after a pasted project path.
      type((old) => (!target && !folder && !location && old.trim() ? old : next.displayPath))
      setName(null)
    } catch (e) {
      fail(e instanceof Error ? e.message : '无法打开这个目录。')
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    void browse()
  }, [])
  async function accept() {
    if (!canChoose || busy || name !== null) return
    fail('')
    setBusy('save')
    try {
      if (reference) reference.select(path.trim())
      else if (destination) destination(path.trim())
      else if (added) added(await addProject(path.trim()))
    } catch (e) {
      fail(e instanceof Error ? e.message : '无法添加项目。')
    } finally {
      setBusy(null)
    }
  }
  return (
    <Dialog
      title={reference ? '引用外部资源' : destination ? '选择保存文件夹' : '添加项目'}
      close={close}
      locked={busy === 'save' || busy === 'create'}
    >
      <div className="project-picker" aria-busy={!!busy}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy) void browse(path.trim())
          }}
        >
          <label htmlFor="project-folder">
            {reference ? '本机文件或文件夹路径' : '本机文件夹'}
          </label>
          <div className="folder-path">
            <input
              ref={field}
              title={path}
              id="project-folder"
              type="text"
              autoComplete="off"
              spellCheck={false}
              disabled={!!busy}
              value={path}
              onChange={(e) => {
                type(e.target.value)
                setName(null)
                fail('')
              }}
              onFocus={(e) => e.target.select()}
              placeholder={location?.labels.prompt ?? '粘贴本机文件夹路径'}
            />
            <button className="outline" disabled={!path.trim() || !!busy}>
              转到
            </button>
          </div>
        </form>
        <div className="folder-toolbar">
          {inside && (
            <button
              className="icon"
              aria-label="上级"
              title="上级"
              disabled={!!busy}
              onClick={() => void browse(location?.parent)}
            >
              <ArrowUp />
            </button>
          )}
          <nav aria-label="目录路径">
            <button
              aria-label="此电脑"
              aria-current={inside ? undefined : 'location'}
              disabled={!!busy}
              onClick={() => void browse()}
            >
              <Desktop /> 此电脑
            </button>
            <div className="folder-trail" ref={trail}>
              {location?.crumbs.map((c) => (
                <button
                  key={c.path}
                  aria-current={c.path === location.path ? 'location' : undefined}
                  disabled={!!busy}
                  title={c.name}
                  onClick={() => void browse(c.path)}
                >
                  <CaretRight /> <span>{c.name}</span>
                </button>
              ))}
            </div>
          </nav>
          {inside && !reference && (
            <button
              className="text"
              aria-label="新建文件夹"
              aria-expanded={name !== null}
              title="新建文件夹"
              disabled={!!busy || changed || !location?.canUse}
              onClick={() => {
                fail('')
                setName(name === null ? '' : null)
              }}
            >
              <FolderSimplePlus /> <span>新建文件夹</span>
            </button>
          )}
        </div>
        {name !== null && location && (
          <form
            className="folder-path new-folder"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy && name.trim()) void browse(location.path, name.trim())
            }}
          >
            <input
              id="new-folder-name"
              aria-label="文件夹名称"
              placeholder="文件夹名称"
              autoFocus
              autoComplete="off"
              value={name}
              disabled={!!busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !busy && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  setName(null)
                  fail('')
                }
              }}
            />
            <button className="outline" disabled={!!busy || !name.trim()}>
              创建
            </button>
            <button
              type="button"
              aria-label="取消新建"
              className="icon"
              disabled={!!busy}
              onClick={() => {
                setName(null)
                fail('')
              }}
            >
              <X />
            </button>
          </form>
        )}
        {inside && location ? (
          <div className="folder-list" aria-label="子文件夹" key={location.path}>
            {location.dirs.map((d) => (
              <button
                key={d.path}
                title={d.name}
                disabled={!!busy}
                onClick={() => void browse(d.path)}
              >
                <FolderSimple />
                <span>{d.name}</span>
                <CaretRight />
              </button>
            ))}
            {!location.dirs.length && <p>没有可浏览的子文件夹</p>}
          </div>
        ) : (
          <div className="computer-places">
            {reference && reference.projects.length > 0 && (
              <section aria-label="已登记的项目">
                <h3>已登记的项目</h3>
                {reference.projects.map((p) => (
                  <button
                    key={p.id}
                    disabled={!!busy}
                    title={p.path}
                    onClick={() => void browse(p.path)}
                  >
                    <FolderSimple />
                    {p.name}
                    <span>{p.displayPath || p.path}</span>
                    <CaretRight />
                  </button>
                ))}
              </section>
            )}
            {!!drives.length && (
              <section aria-label={location?.labels.drives}>
                <h3>{location?.labels.drives}</h3>
                <div className="drive-grid">
                  {drives.map((d) => (
                    <button
                      key={d.path}
                      disabled={!!busy}
                      title={d.path}
                      onClick={() => void browse(d.path)}
                    >
                      <HardDrives /> {d.name} <CaretRight />
                    </button>
                  ))}
                </div>
              </section>
            )}
            <section aria-label={location?.labels.places}>
              <h3>{location?.labels.places}</h3>
              {places.map((p) => (
                <button
                  key={p.kind}
                  disabled={!!busy}
                  title={p.displayPath}
                  aria-label={p.name}
                  onClick={() => void browse(p.path)}
                >
                  {p.kind === 'home' ? (
                    <HouseSimple />
                  ) : p.kind === 'root' ? (
                    <TerminalWindow />
                  ) : (
                    <FolderOpen />
                  )}
                  {p.name}
                  <span>{p.displayPath}</span>
                  <CaretRight />
                </button>
              ))}
            </section>
          </div>
        )}
        {path.trim() && (
          <div className="folder-current" title={path}>
            <FolderOpen /> {changed ? '输入路径' : '当前位置'} <b>{path.trim()}</b>
          </div>
        )}
        {error && <div role="alert">{error}</div>}
        <div className="setting-actions project-actions">
          <button className="text" disabled={busy === 'save' || busy === 'create'} onClick={close}>
            取消
          </button>
          <button
            className="primary"
            disabled={!canChoose || !!busy || name !== null}
            onClick={() => void accept()}
          >
            <FolderPlus />
            {reference ? '插入引用' : busy === 'save' ? '正在添加…' : '使用此文件夹'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' })
function stamp(value: number) {
  return (new Date(value).toDateString() === new Date().toDateString() ? time : date).format(value)
}

export function LibraryList({
  projects,
  chats,
  projectId,
  conversationId,
  goProject,
  goChat,
  create,
  add,
  rename,
  running,
  disabled,
}: {
  projects: Project[]
  chats: Summary[]
  projectId: string
  conversationId: string
  goProject: (id: string) => void
  goChat: (id: string) => void
  create: (project: string) => void
  add: () => void
  rename: (c: Summary) => void
  running: (id: string) => boolean
  disabled: boolean
}) {
  const [closed, collapse] = useState<Set<string>>(() => new Set())
  function open(id: string) {
    collapse((prev) => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }
  useEffect(() => {
    open(projectId)
  }, [projectId, conversationId])
  const groups = new Map<string, Summary[]>()
  for (const chat of chats) {
    const group = groups.get(chat.projectId)
    if (group) group.push(chat)
    else groups.set(chat.projectId, [chat])
  }
  function rows(id: string) {
    return groups.get(id)?.map((c) => (
      <div className="thread-row" key={c.id}>
        <button
          className="library-item thread-item"
          disabled={disabled}
          title={c.title || '对话'}
          aria-current={conversationId === c.id}
          onClick={() => goChat(c.id)}
        >
          {!id && <ChatTeardropText />}
          <span>{c.title || '对话'}</span>
          {running(c.id) ? (
            <span className="busy-thread" role="status" aria-label="进行中" />
          ) : (
            <time dateTime={new Date(c.updated).toISOString()}>{stamp(c.updated)}</time>
          )}
        </button>
        <button
          title="重命名对话"
          aria-label={'重命名 ' + c.title}
          className="edit-title"
          disabled={disabled}
          onClick={() => rename(c)}
        >
          <PencilSimple />
        </button>
      </div>
    ))
  }
  return (
    <div className="library">
      <section aria-label="项目">
        <div className="library-heading">
          项目
          <button
            title="添加项目"
            aria-label="添加项目"
            className="icon"
            onClick={add}
            disabled={disabled}
          >
            <FolderSimplePlus />
          </button>
        </div>
        {projects.map((p) => {
          const folded = closed.has(p.id)
          return (
            <div className="project-tree" key={p.id} role="group" aria-label={p.name}>
              <div className="folder-row" data-current={p.id === projectId}>
                <button
                  className="folder-toggle"
                  aria-label={(folded ? '展开' : '折叠') + p.name}
                  aria-expanded={!folded}
                  onClick={() =>
                    folded ? open(p.id) : collapse((prev) => new Set(prev).add(p.id))
                  }
                >
                  {folded ? <CaretRight /> : <CaretDown />}
                </button>
                <button
                  className="library-item"
                  disabled={disabled}
                  title={p.displayPath || p.path}
                  onClick={() => {
                    open(p.id)
                    goProject(p.id)
                  }}
                >
                  {p.id === projectId ? <FolderOpen /> : <FolderSimple />}
                  <span>{p.name}</span>
                </button>
                <button
                  className="folder-new"
                  title="在项目中新建对话"
                  aria-label={'在' + p.name + '中新建对话'}
                  disabled={disabled}
                  onClick={() => {
                    open(p.id)
                    create(p.id)
                  }}
                >
                  <NotePencil />
                </button>
              </div>
              {!folded && (
                <div className="nested-chats">
                  {rows(p.id) || (
                    <button className="empty" disabled={disabled} onClick={() => create(p.id)}>
                      新建项目对话
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
        {!projects.length && (
          <button className="library-item add-first" onClick={add} disabled={disabled}>
            <FolderSimple />
            打开项目文件夹
          </button>
        )}
      </section>
      <section className="independent" aria-label="未归入项目">
        <div className="library-heading">
          <button aria-current={!projectId} onClick={() => goProject('')} disabled={disabled}>
            <HouseSimple />
            未归入项目
          </button>
          <button
            className="icon"
            title="新建独立对话"
            aria-label="新建独立对话"
            onClick={() => create('')}
            disabled={disabled}
          >
            <NotePencil />
          </button>
        </div>
        {rows('')}
      </section>
    </div>
  )
}

export function Command({ text }: { text: string }) {
  const [command, ...result] = text.split('\n')
  return (
    <details className="command">
      <summary>
        <TerminalWindow /> Shell <code>{command}</code>
      </summary>
      {result.length > 0 && <pre className="output">{result.join('\n')}</pre>}
    </details>
  )
}

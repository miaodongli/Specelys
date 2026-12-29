import { lazy, Suspense, useState } from 'react'
import {
  ArrowLeft,
  SignOut,
  ArrowUpRight,
  FolderOpen,
  Plugs,
  Plus,
  Sidebar,
  ArrowsOutSimple,
  X,
  ArrowsInSimple,
  Square,
  CircleNotch,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import type { Recover } from './RecoveryShelf'
import { PluginIcon } from './PluginIcon'
import { forProject, type Plugin } from './plugins'
import { LabCat } from './brand/LabCat'
import { ProjectDialog } from './Workspace'
import type { Project } from './library'
import type { Desk, Prompt, DocumentLink } from './desk'
import './workbench.css'

const RecoveryShelf = lazy(() =>
  import('./RecoveryShelf').then(({ RecoveryShelf }) => ({ default: RecoveryShelf })),
)
export function Workbench({
  plugins,
  project,
  projects,
  tools,
  loading,
  error,
  start,
  market,
  back,
  choose,
  enter,
  resume,
  desk,
  recover,
}: {
  recover: Recover
  plugins: Plugin[]
  project?: Project
  projects: Project[]
  tools: boolean
  loading: boolean
  error: string
  start: (plugin: Plugin, project?: Project, doc?: DocumentLink) => void
  market: (id?: string) => void
  back: () => void
  choose: () => void
  enter: (p: Project) => void
  resume: (plugin: Plugin, project?: Project) => void
  desk: Desk
}) {
  const [all, showAll] = useState(false)
  const [search, filter] = useState('')
  const entries = plugins.filter((p) => p.installed && p.enabled)
  const open = desk.visible(project)
  const recent = projects.filter((p) =>
    (p.name + ' ' + p.path).toLowerCase().includes(search.toLowerCase()),
  )
  const live = [...desk.slots.values()]
  const docs = project ? desk.documents(project) : []
  return (
    <main className="wb-home">
      <div className="wb-body">
        <header>
          <button
            className="icon"
            aria-label={tools ? '工作台首页' : '回到对话'}
            title="返回"
            onClick={back}
          >
            <ArrowLeft />
          </button>
          <h1>{tools ? project?.name || '独立工作台' : '工作台'}</h1>
          <div className="grow" />
          <button className="outline" onClick={() => market()}>
            <Plugs />
            插件市场
          </button>
        </header>
        {error && <div role="alert">{error}</div>}
        <Suspense fallback={null}>
          <RecoveryShelf
            desk={desk}
            projects={projects}
            plugins={plugins}
            filter={tools ? project?.id || '' : undefined}
            locked={loading}
            recover={recover}
          />
        </Suspense>
        <div className={tools ? 'wb-picker' : 'wb-columns'}>
          <section>
            <div className="wb-list-top">
              <h2>{tools ? '可用工具' : '独立开始'}</h2>
              {!tools && <LabCat state="idle" />}
            </div>
            {!tools && <p>直接打开工具，随时可以保存到本机或项目。</p>}
            <div className="wb-tools">
              {entries.map((p) => {
                const slot = open.find((s) => s.plugin.id === p.id)
                const allowed = forProject(p, project?.id)
                return (
                  <button
                    key={p.id}
                    className="wb-tool"
                    disabled={loading}
                    aria-label={p.name}
                    onClick={() => (allowed ? start(p, project) : market(p.id))}
                  >
                    <PluginIcon plugin={p} />
                    <span>
                      <strong>{p.name}</strong>
                      <small>
                        {!allowed
                          ? '保留旧版限制 · 前往启用'
                          : slot
                            ? (slot.running.size
                                ? '计算中 · '
                                : slot.snapshot.dirty
                                  ? '未保存 · '
                                  : '') + slot.snapshot.name
                            : p.description}
                      </small>
                    </span>
                    <ArrowUpRight />
                  </button>
                )
              })}
              {loading ? (
                <span role="status">读取工具列表…</span>
              ) : (
                <button className="wb-tool wb-add" onClick={() => market()}>
                  <i>
                    <Plus />
                  </i>
                  <span>
                    <strong>添加工具</strong>
                  </span>
                </button>
              )}
            </div>
          </section>
          {!tools && (
            <section className="wb-projects">
              <div className="wb-list-top">
                <h2>从项目打开</h2>
                <div className="grow" />
                <button className="text" onClick={choose}>
                  <Plus />
                  添加项目
                </button>
              </div>
              {all ? (
                <input
                  aria-label="查找项目"
                  placeholder="项目名称或路径"
                  value={search}
                  onChange={(e) => filter(e.target.value)}
                />
              ) : (
                <p>
                  {projects.length
                    ? '选择项目，继续上次保存的工作。'
                    : '添加本机文件夹，按项目组织多个工程。'}
                </p>
              )}
              <div className="wb-project-list">
                {recent.slice(0, all ? undefined : 5).map((p) => (
                  <button
                    className="wb-tool"
                    key={p.id}
                    title={p.displayPath || p.path}
                    aria-label={'打开项目工作台 ' + p.name}
                    disabled={loading}
                    onClick={() => enter(p)}
                  >
                    <FolderOpen />
                    <span>
                      <strong>{p.name}</strong>
                      <small dir="rtl">{p.displayPath || p.path}</small>
                    </span>
                    {desk.visible(p).length > 0 && <em>已打开</em>}
                  </button>
                ))}
                {all && !recent.length && <p>未找到项目</p>}
              </div>
              {projects.length > 5 && (
                <button
                  className="text"
                  onClick={() => {
                    showAll(!all)
                    filter('')
                  }}
                >
                  {all ? '仅看最近' : '查看全部项目'}
                </button>
              )}
            </section>
          )}
        </div>
        {!tools && live.length > 0 && (
          <section className="wb-recent">
            <h2>正在编辑</h2>
            {live.map((s) => (
              <button
                className="wb-tool"
                key={s.instance}
                onClick={() => resume(s.plugin, s.project)}
              >
                <PluginIcon compact plugin={s.plugin} />
                <strong>{s.snapshot.name}</strong>
                <small>
                  {s.project?.name || '独立工作台'} · {s.plugin.name}
                </small>
                <div className="grow" />
                {s.snapshot.dirty && <em>未保存</em>}
                <ArrowUpRight />
              </button>
            ))}
          </section>
        )}
        {!!docs.length && (
          <section className="wb-recent">
            <h2>已保存的工程</h2>
            {docs.map((doc) => {
              const plugin = entries.find(
                (p) =>
                  p.id === doc.plugin &&
                  p.generation === doc.generation &&
                  forProject(p, project?.id),
              )
              if (!plugin) return null
              return (
                <button
                  key={doc.reference}
                  className="wb-tool"
                  onClick={() => start(plugin, project, doc)}
                >
                  <PluginIcon compact plugin={plugin} />
                  <strong>{doc.path}</strong>
                  <small>{plugin.name}</small>
                  <div className="grow" />
                  <ArrowUpRight />
                </button>
              )
            })}
          </section>
        )}
      </div>
    </main>
  )
}

// Keep every open frame in a stable location. Hiding one must not navigate it
// or lose edits when the user goes to another conversation, project or plugin.
export function Frames({
  desk,
  visible,
  project,
  focus,
  fullscreen,
  side,
  expand,
  back,
  hub,
  home,
  library,
}: {
  desk: Desk
  visible: boolean
  project?: Project
  focus: boolean
  fullscreen: (v: boolean) => void
  side: boolean
  expand: (v: boolean) => void
  back: () => void
  hub: () => void
  home: () => void
  library: () => void
}) {
  const current = desk.current(project)
  const slots = desk.visible(project)
  return (
    <section className="canvas plugin-canvas" hidden={!visible}>
      <div className="bar workTop title">
        {!focus && (
          <>
            <button className="icon" title="回到对话" aria-label="回到对话" onClick={back}>
              <ArrowLeft />
            </button>
            <button className="icon" aria-label="项目与历史" title="项目与历史" onClick={library}>
              <FolderOpen />
            </button>
            <span className="project-work" title={project?.path}>
              {project?.name || '独立工作台'}
            </span>
          </>
        )}
        <div className="plugin-tabs" role="tablist" aria-label="当前工作台的工程">
          {slots.map((slot) => (
            <button
              key={slot.instance}
              role="tab"
              aria-selected={slot === current}
              onClick={() => desk.select(slot)}
              title={slot.snapshot.name}
            >
              {slot.running.size ? (
                <CircleNotch className="spin" />
              ) : (
                <PluginIcon plugin={slot.plugin} compact />
              )}
              {slot.plugin.name}
              {slot.snapshot.dirty && (
                <span role="img" aria-label="未保存">
                  •
                </span>
              )}
            </button>
          ))}
        </div>
        <button className="icon" aria-label="打开其他工具" title="打开其他工具" onClick={hub}>
          <Plus />
        </button>
        <div className="grow" />
        {current?.draft?.status && (
          <span
            className="draft-status"
            role="status"
            data-warning={current.draft.warning || undefined}
            title={current.draft.status}
          >
            {current.draft.status}
          </span>
        )}
        {current &&
          Array.from(current.running.values()).map((task) => (
            <button
              key={task.id}
              className="outline task-stop"
              title={'停止' + task.label}
              onClick={() => desk.stop(current, task.id)}
            >
              <Square weight="fill" />
              停止{task.label}
            </button>
          ))}
        {current && (
          <button
            className="icon"
            aria-label="关闭工程"
            title="关闭工程"
            onClick={() =>
              void desk.close(current).then((ok) => {
                if (ok && !desk.current(project)) hub()
              })
            }
          >
            <X />
          </button>
        )}
        <button
          className="icon"
          aria-label={focus ? '退出专注' : '专注模式'}
          title={focus ? '退出专注' : '专注模式'}
          onClick={() => fullscreen(!focus)}
        >
          {focus ? <ArrowsInSimple /> : <ArrowsOutSimple />}
        </button>
        {!focus && (
          <button
            className="icon"
            title="关闭工作台"
            aria-label="关闭工作台"
            onClick={() =>
              void desk.closeBench(project).then((ok) => {
                if (ok) home()
              })
            }
          >
            <SignOut />
          </button>
        )}
        {!side && !focus && (
          <button className="outline" aria-label="展开 Agent" onClick={() => expand(true)}>
            <Sidebar />
            Agent
          </button>
        )}
      </div>
      {Array.from(desk.slots.values()).map((slot) => (
        <iframe
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          key={slot.instance}
          title={slot.plugin.name + ' 工作台'}
          hidden={!visible || slot !== current}
          src={
            '/extensions/' +
            slot.plugin.id +
            '/' +
            slot.plugin.generation +
            (slot.plugin.projects ? '?project=' + encodeURIComponent(slot.project?.id || '') : '')
          }
          onLoad={(e) => desk.connect(slot, e.currentTarget)}
        />
      ))}
      {!current && (
        <button className="outline" onClick={hub}>
          选择工具
        </button>
      )}
    </section>
  )
}
export function Decision({ prompt, projects }: { prompt: Prompt; projects: Project[] }) {
  const [path, edit] = useState(prompt.filename || '')
  const writing = prompt.filename !== undefined
  const [folder, setFolder] = useState('')
  const [pick, browse] = useState(false)
  const [destinationProject, dest] = useState('')
  const [skip, omit] = useState<string[]>([])
  const invalid = writing && (!path.trim() || (prompt.standalone && !destinationProject && !folder))
  const choose = (label: string) =>
    prompt.finish(label, path, destinationProject ? { destinationProject } : { folder }, skip)
  if (pick)
    return (
      <ProjectDialog
        close={() => browse(false)}
        destination={(v) => {
          setFolder(v)
          browse(false)
        }}
      />
    )
  return (
    <Dialog title={prompt.title} close={() => choose('取消')}>
      <p className="project-dest">{prompt.detail}</p>
      {!!prompt.entries?.length && (
        <div className="wb-save-list">
          {prompt.entries.map((e) => (
            <label key={e.id}>
              <input
                type="checkbox"
                checked={!skip.includes(e.id)}
                onChange={(ev) =>
                  omit(ev.target.checked ? skip.filter((v) => v !== e.id) : [...skip, e.id])
                }
              />
              {e.name}
            </label>
          ))}
        </div>
      )}
      {prompt.standalone && (
        <div className="wb-destination">
          <select
            aria-label="保存位置"
            value={destinationProject}
            onChange={(e) => dest(e.target.value)}
          >
            <option value="">本机文件夹</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                归入项目 · {p.name}
              </option>
            ))}
          </select>
          {!destinationProject && (
            <button className="outline" onClick={() => browse(true)}>
              <FolderOpen />
              {folder || '选择文件夹'}
            </button>
          )}
        </div>
      )}
      {writing && (
        <input
          autoFocus
          readOnly={prompt.fixed}
          className="project-output"
          aria-label="文件名或相对路径"
          value={path}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !invalid) choose('确认写入')
          }}
        />
      )}
      <div className="mp-confirm">
        {prompt.choices.map((label, i) => (
          <button
            key={label}
            className={i === prompt.choices.length - 1 ? 'primary' : 'outline'}
            disabled={i > 0 && !!invalid}
            onClick={() => choose(label)}
          >
            {label}
          </button>
        ))}
      </div>
    </Dialog>
  )
}

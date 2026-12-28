import { useState } from 'react'
import {
  ArrowLeft,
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
import { PluginIcon } from './PluginIcon'
import type { Plugin } from './plugins'
import type { Project } from './library'
import type { Desk, Prompt } from './desk'
import './workbench.css'

export function Workbench({
  plugins,
  project,
  loading,
  error,
  start,
  market,
  back,
  choose,
  desk,
}: {
  plugins: Plugin[]
  project?: Project
  loading: boolean
  error: string
  start: (p: Plugin) => void
  market: () => void
  back: () => void
  choose: () => void
  desk: Desk
}) {
  const entries = plugins.filter((p) => p.enabled)
  const open = desk.visible(project)
  return (
    <main className="wb-home">
      <div className="wb-body">
        <header>
          <button className="icon" aria-label="回到对话" title="回到对话" onClick={back}>
            <ArrowLeft />
          </button>
          <h1>工作台</h1>
          <div className="grow" />
          <button className="outline" onClick={() => market()}>
            <Plugs />
            插件市场
          </button>
        </header>
        {error && <div role="alert">{error}</div>}
        <section>
          <div className="wb-list-top">
            <h2>{project ? project.name + ' 的工具' : '项目工具'}</h2>
            <div className="grow" />
            <button className="text" onClick={choose}>
              <FolderOpen />
              {project ? '切换项目' : '选择项目文件夹'}
            </button>
          </div>
          <div className="wb-tools">
            {entries.map((p) => {
              const slot = open.find((s) => s.plugin.id === p.id)
              return (
                <button key={p.id} className="wb-tool" aria-label={p.name} onClick={() => start(p)}>
                  <PluginIcon plugin={p} />
                  <span>
                    <strong>{p.name}</strong>
                    {slot && (
                      <small>
                        {slot.running.size ? '计算中 · ' : slot.snapshot.dirty ? '未保存 · ' : ''}
                        {slot.snapshot.name}
                      </small>
                    )}
                  </span>
                  <ArrowUpRight />
                </button>
              )
            })}
            {!loading && (
              <button className="wb-tool wb-add" onClick={() => market()}>
                <i>
                  <Plus />
                </i>
                <span>
                  <strong>添加工具</strong>
                </span>
              </button>
            )}
            {loading && <span>正在读取工具列表…</span>}
          </div>
        </section>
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
              {project?.name}
            </span>
          </>
        )}
        <div className="plugin-tabs" role="tablist" aria-label="当前项目的工程">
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
            (slot.plugin.projects ? '?project=' + encodeURIComponent(slot.project.id) : '')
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
export function Decision({ prompt }: { prompt: Prompt }) {
  const [path, edit] = useState(prompt.filename || '')
  const writing = prompt.filename !== undefined
  const choose = (label: string) => prompt.finish(label, path)
  return (
    <Dialog title={prompt.title} close={() => choose('取消')}>
      <p className="project-dest">{prompt.detail}</p>
      {writing && (
        <input
          autoFocus
          className="project-output"
          aria-label="文件名或相对路径"
          value={path}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && path.trim()) choose('确认写入')
          }}
        />
      )}
      <div className="mp-confirm">
        {prompt.choices.map((label, i) => (
          <button
            key={label}
            className={i === prompt.choices.length - 1 ? 'primary' : 'outline'}
            disabled={writing && i > 0 && !path.trim()}
            onClick={() => choose(label)}
          >
            {label}
          </button>
        ))}
      </div>
    </Dialog>
  )
}

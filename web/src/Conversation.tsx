import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowClockwise,
  CaretDown,
  Check,
  FolderOpen,
  FolderPlus,
  FolderSimple,
  HouseSimple,
  NotePencil,
  PencilSimple,
  Quotes,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import type { Project, Summary, Message } from './library'
import { CopyButton } from './CopyButton'

function usePopup() {
  const [shown, open] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!shown) return
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) open(false)
    }
    function keys(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        open(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', keys)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', keys)
    }
  }, [shown])
  return { shown, open, trigger, root }
}

export function QuickMenu({
  title,
  icon,
  children,
}: {
  title: string
  icon: ReactNode
  children: ReactNode
}) {
  const { shown, open, trigger, root } = usePopup()
  return (
    <div className="quick-menu" ref={root}>
      <button
        className="icon"
        title={title}
        ref={trigger}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => open(!shown)}
      >
        {icon}
      </button>
      {shown && (
        <div
          className="quick-popup"
          role="dialog"
          aria-label={title}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) open(false)
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export function ProjectMenu({
  project,
  projects,
  visit,
  create,
  add,
  files,
  disabled,
}: {
  project?: Project
  projects: Project[]
  visit: (id: string) => void
  create: () => void
  add: () => void
  files: () => void
  disabled: boolean
}) {
  const { shown, open, trigger, root } = usePopup()
  const path = project?.displayPath || project?.path
  const title = project?.name || '选择项目'
  return (
    <div className="project-menu" ref={root}>
      <button
        ref={trigger}
        className="project-link"
        aria-label={project ? '项目菜单 ' + title : title}
        title={path || title}
        aria-expanded={shown}
        aria-haspopup="dialog"
        onClick={() => open(!shown)}
      >
        <FolderSimple />
        <span className="project-name">{title}</span>
        <CaretDown />
      </button>
      {shown && (
        <div className="project-popup" role="dialog" aria-label="选择或管理项目">
          {project && (
            <>
              <div className="project-path" title={path}>
                {path}
              </div>
              <button
                onClick={() => {
                  open(false)
                  files()
                }}
              >
                <FolderOpen />
                项目文件
              </button>
              <button
                disabled={disabled}
                onClick={() => {
                  open(false)
                  create()
                }}
              >
                <NotePencil />
                在此项目中新建对话
              </button>
              <CopyButton text={path!} label="复制项目路径" visible />
            </>
          )}
          <div className="project-switch">
            <small>切换项目</small>
            {projects.map((p) => (
              <button
                key={p.id}
                disabled={disabled}
                aria-current={project?.id === p.id}
                title={p.displayPath || p.path}
                onClick={() => {
                  open(false)
                  visit(p.id)
                }}
              >
                <FolderSimple />
                <span>{p.name}</span>
                {p.id === project?.id && <Check />}
              </button>
            ))}
            <button
              disabled={disabled}
              onClick={() => {
                open(false)
                visit('')
              }}
            >
              <HouseSimple />
              <span>未归入项目</span>
              {!project && <Check />}
            </button>
          </div>
          <button
            disabled={disabled}
            onClick={() => {
              open(false)
              add()
            }}
          >
            <FolderPlus />
            添加项目
          </button>
        </div>
      )}
    </div>
  )
}

export function RenameDialog({
  chat,
  save,
  close,
}: {
  chat: Summary
  save: (s: Summary, title: string | null) => Promise<void>
  close: () => void
}) {
  const [text, set] = useState(chat.title)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  async function commit(value: string | null) {
    wait(true)
    try {
      await save(chat, value)
      close()
    } catch (e) {
      fail(e instanceof Error ? e.message : '未能修改标题。')
      wait(false)
    }
  }
  return (
    <Dialog title="重命名对话" close={close} locked={busy}>
      <form
        className="thread-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && text.trim()) void commit(text)
        }}
      >
        <label>
          对话标题
          <input
            ref={field}
            value={text}
            maxLength={100}
            disabled={busy}
            required
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <div className="bar">
          <button type="button" disabled={busy} className="text" onClick={() => void commit(null)}>
            恢复自动标题
          </button>
          <div className="grow" />
          <button type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="primary" disabled={busy || !text.trim()}>
            保存
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export type Replay = { index: number; edit: boolean }
export function ReplayDialog({
  item,
  messages,
  model,
  close,
  send,
}: {
  item: Replay
  messages: Message[]
  model: string
  close: () => void
  send: (text: string) => Promise<void>
}) {
  const [text, set] = useState(messages[item.index].text)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (item.edit) field.current?.focus()
  }, [])
  async function commit() {
    if (busy || !text.trim()) return
    wait(true)
    try {
      await send(text.trim())
    } catch (e) {
      fail(e instanceof Error ? e.message : '未能创建分支。')
      wait(false)
    }
  }
  return (
    <Dialog title={item.edit ? '编辑并重新发送' : '重新生成回复'} close={close} locked={busy}>
      <div className="thread-form">
        <textarea
          ref={field}
          aria-label="重新发送的消息"
          maxLength={2400}
          rows={5}
          value={text}
          onChange={(e) => set(e.target.value)}
          disabled={busy}
        />
        <p>用 {model} 在新分支中发送。原对话保留，文件和工作台保持当前状态。任务可能再次执行。</p>
        {error && <p role="alert">{error}</p>}
        <div className="bar">
          <div className="grow" />
          <button onClick={close} disabled={busy}>
            取消
          </button>
          <button className="primary" onClick={commit} disabled={busy || !text.trim()}>
            在新分支发送
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function MessageActions({
  message,
  index,
  disabled,
  quote,
  replay,
}: {
  message: Message
  index: number
  disabled: boolean
  quote: (message: string) => void
  replay: (r: Replay) => void
}) {
  const human = message.role === 'you'
  const label = human ? '编辑并重新发送' : '重新生成回复'
  return (
    <div className="message-actions" role="group" aria-label={human ? '消息操作' : '回复操作'}>
      <CopyButton text={message.text} label={human ? '复制消息' : '复制回复'} />
      {!human && (
        <button title="引用回复" aria-label="引用回复" onClick={() => quote(message.text)}>
          <Quotes />
        </button>
      )}
      {index >= 0 && (
        <button
          title={label}
          aria-label={label}
          disabled={disabled}
          onClick={() => replay({ index, edit: human })}
        >
          {human ? <PencilSimple /> : <ArrowClockwise />}
        </button>
      )}
    </div>
  )
}

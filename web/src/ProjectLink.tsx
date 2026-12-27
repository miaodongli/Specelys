import { createContext, useContext, type ReactNode } from 'react'
import { DownloadSimple, FolderOpen, FileText } from '@phosphor-icons/react'
import { projectTarget, type LocalTarget } from './projectPath'

export type FileIntent = LocalTarget & { download?: boolean; locate?: boolean }
type Context = {
  project: string
  root: string
  chat: string
  directory?: string
  open: (intent: FileIntent) => void
}
export const FileContext = createContext<Context | null>(null)

export function ProjectLink({
  raw,
  label,
  code = false,
  children,
}: {
  raw: string
  label: string
  code?: boolean
  children: ReactNode
}) {
  const ctx = useContext(FileContext)
  if (!ctx) return <>{children}</>
  const relative = ctx.directory && !/^(?:\/|sandbox:)/.test(raw)
  const target = projectTarget(
    relative ? ctx.directory + '/' + raw.replace(/^\.\//, '') : raw,
    ctx.root,
    code,
  )
  if (!target) return <>{children}</>
  const download = !target.folder && /^(?:(?:点击(?:这里)?)?下载|download\b)/i.test(label.trim())
  const locate = !target.folder && /^(?:定位|在项目中定位|show in folder\b)/i.test(label.trim())
  const params = new URLSearchParams({ project: ctx.project, file: target.path })
  if (ctx.chat) params.set('chat', ctx.chat)
  if (target.folder) params.set('folder', '1')
  if (target.line) params.set('line', String(target.line))
  const Mark = target.folder || locate ? FolderOpen : download ? DownloadSimple : FileText
  return (
    <a
      className="project-file-link"
      href={'#' + params}
      title={(download ? '下载 ' : locate ? '定位 ' : '打开 ') + (target.path || '项目文件')}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        ctx.open({ ...target, download, locate })
      }}
    >
      <Mark aria-hidden="true" />
      {children}
    </a>
  )
}

// Recognise explicit sandbox paths in prose, but never rewrite fenced code.
export function LinkedText({ text }: { text: string }) {
  const parts = text.split(
    /((?<![a-z0-9_./:-])(?:sandbox:)?\/work\/[^\s，。？！；、：）】<>"'\x60)\]]+)/giu,
  )
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part
        const path = part.replace(/[.,!?;:]+$/, '')
        return (
          <span key={i}>
            <ProjectLink raw={path} label={path}>
              {path}
            </ProjectLink>
            {part.slice(path.length)}
          </span>
        )
      })}
    </>
  )
}

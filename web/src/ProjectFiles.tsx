import { useEffect, useRef, useState, useContext, type ReactNode } from 'react'
import {
  ArrowClockwise,
  ArrowUp,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretRight,
  Code,
  DownloadSimple,
  Eye,
  File,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  X,
  WarningCircle,
} from '@phosphor-icons/react'
import { files, fileContent, type Project, type FolderPage } from './library'
import { displayFilePath, fileName, joinPath, parentPath, viewKind } from './projectPath'
import { FileContext, type FileIntent } from './ProjectLink'
import { Answer } from './LazyAnswer'
import { CopyButton } from './CopyButton'
import './project-files.css'

function size(n?: number) {
  if (n === undefined) return ''
  return n < 1024
    ? n + ' B'
    : n < 1024 ** 2
      ? (n / 1024).toFixed(1) + ' KB'
      : (n / 1024 ** 2).toFixed(1) + ' MB'
}
function errorText(e: unknown) {
  return e instanceof Error && !(e instanceof TypeError) ? e.message : '连接失败，请检查本机服务。'
}

function SafeHTML({ source, title }: { source: string; title: string }) {
  const sent = useRef(false)
  return (
    <iframe
      className="file-html"
      title={title}
      src="/project-preview"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      onLoad={(e) => {
        if (sent.current) return
        sent.current = true
        // The preview is an opaque origin; address only this local child.
        e.currentTarget.contentWindow?.postMessage({ spsPreview: source }, '*')
      }}
    />
  )
}

function Preview({
  target,
  project,
  open,
  download,
}: {
  target: FileIntent
  project: Project
  open: (intent: FileIntent) => void
  download: (path: string) => void
}) {
  const path = target.path
  const kind = viewKind(fileName(path))
  const [body, setBody] = useState<string>()
  const [source, showSource] = useState(!!target.line)
  const [issue, fail] = useState('')
  const [version, refresh] = useState(0)
  const ctx = useContext(FileContext)
  const line = useRef<HTMLElement>(null)
  const raw = kind === 'text' || source
  useEffect(() => {
    const ctrl = new AbortController()
    let url = ''
    async function load() {
      setBody(undefined)
      fail('')
      if (kind === 'other') return
      try {
        const blob = await fileContent(project.id, path, true, ctrl.signal)
        let contents = ''
        if (kind !== 'image') {
          const bytes = await blob.arrayBuffer()
          try {
            contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          } catch {
            throw Error('无法按 UTF-8 文本显示，请下载后打开。')
          }
        }
        if (ctrl.signal.aborted) return
        if (kind === 'image') {
          url = URL.createObjectURL(
            new Blob([blob], {
              type:
                'image/' + fileName(path).split('.').at(-1)!.toLowerCase().replace('jpg', 'jpeg'),
            }),
          )
          setBody(url)
        } else if (contents.includes('\0')) fail('无法按文本显示，请下载后打开。')
        else setBody(contents)
      } catch (e) {
        if (!ctrl.signal.aborted) fail(errorText(e))
      }
    }
    void load()
    return () => {
      ctrl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [project.id, path, kind, version])
  useEffect(() => {
    line.current?.scrollIntoView({ block: 'center' })
  }, [body, target.line, source])
  function textView(content: string) {
    if (!target.line) return content
    const parts = content.split('\n')
    const n = target.line - 1
    if (n >= parts.length) return content
    return (
      <>
        {n ? parts.slice(0, n).join('\n') + '\n' : ''}
        <mark ref={line}>{parts[n] || ' '}</mark>
        {'\n' + parts.slice(n + 1).join('\n')}
      </>
    )
  }
  const note = (children: ReactNode) => <div className="file-note">{children}</div>
  return (
    <>
      <div className="file-actions">
        <button
          onClick={() => open({ path, locate: true })}
          title="在项目中定位"
          aria-label="在项目中定位"
        >
          <FolderOpen />
          定位
        </button>
        <button title="下载文件" aria-label="下载文件" onClick={() => download(path)}>
          <DownloadSimple />
          下载
        </button>
        <CopyButton text={displayFilePath(project, path)} label="复制路径" />
        {(kind === 'html' || kind === 'markdown') && (
          <button
            onClick={() => showSource(!source)}
            title={source ? '预览' : '查看源码'}
            aria-label={source ? '预览' : '查看源码'}
          >
            {source ? <Eye /> : <Code />}
          </button>
        )}
        {kind !== 'other' && (
          <button title="重新加载" aria-label="重新加载" onClick={() => refresh((v) => v + 1)}>
            <ArrowClockwise />
          </button>
        )}
      </div>
      {issue ? (
        note(
          <>
            <WarningCircle />
            <p role="alert">{issue}</p>
          </>,
        )
      ) : kind === 'other' ? (
        note(
          <>
            <File />
            <p>此类型请用对应应用或插件打开。</p>
            <button className="outline" onClick={() => download(path)}>
              下载到本机
            </button>
          </>,
        )
      ) : body === undefined ? (
        note(<p role="status">正在打开…</p>)
      ) : !body ? (
        note(<p>这是一个空文件</p>)
      ) : raw ? (
        <pre className="file-source" tabIndex={0}>
          {textView(body)}
        </pre>
      ) : kind === 'html' ? (
        <SafeHTML key={version} title={fileName(path)} source={body} />
      ) : kind === 'image' ? (
        <div className="file-image">
          <img
            src={body}
            alt={fileName(path)}
            onError={() => fail('无法显示此图片，请下载后打开。')}
          />
        </div>
      ) : (
        <article className="file-markdown" tabIndex={0}>
          <FileContext.Provider value={ctx && { ...ctx, directory: parentPath(path) }}>
            <Answer text={body} />
          </FileContext.Provider>
        </article>
      )}
    </>
  )
}

function FolderList({
  target,
  project,
  open,
  download,
}: {
  target: FileIntent
  project: Project
  open: (intent: FileIntent) => void
  download: (path: string) => void
}) {
  const dir = target.folder ? target.path : parentPath(target.path)
  const [query, search] = useState('')
  const [offset, jump] = useState(0)
  const [version, refresh] = useState(0)
  const [page, update] = useState<FolderPage>()
  const [selected, select] = useState(target.locate ? fileName(target.path) : '')
  const [issue, fail] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const hit = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    fail('')
    update(undefined)
    const timer = setTimeout(
      () => {
        void files(project.id, dir, { offset, query, locate: selected }, controller.signal).then(
          (data) => {
            if (!controller.signal.aborted) update(data)
          },
          (e) => {
            if (!controller.signal.aborted) fail(errorText(e))
          },
        )
      },
      query ? 160 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [dir, query, offset, version, selected, project.id])
  useEffect(() => {
    if (hit.current) hit.current.scrollIntoView({ block: 'nearest' })
    else if (list.current) list.current.scrollTop = 0
  }, [page])
  function at(n: number) {
    jump(n)
    select('')
  }
  return (
    <>
      <div className="file-search">
        <button
          disabled={!dir}
          title="上级文件夹"
          aria-label="上级文件夹"
          onClick={() => open({ path: dir, locate: true })}
        >
          <ArrowUp />
        </button>
        <label>
          <MagnifyingGlass />
          <input
            type="search"
            aria-label="筛选当前文件夹"
            placeholder="筛选当前文件夹"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              at(0)
            }}
          />
        </label>
        <button title="刷新文件" aria-label="刷新文件" onClick={() => refresh((v) => v + 1)}>
          <ArrowClockwise />
        </button>
      </div>
      <div className="file-list" role="list" aria-label="项目文件列表" ref={list}>
        {issue ? (
          <div className="file-note">
            <p role="alert">{issue}</p>
            <button className="outline" onClick={() => open({ path: dir, folder: true })}>
              查看所在目录
            </button>
          </div>
        ) : !page ? (
          <p role="status" className="file-note">
            正在读取目录…
          </p>
        ) : !page.total ? (
          <div className="file-note">{query ? '未找到匹配项' : '没有可显示的文件'}</div>
        ) : (
          page.entries.map((entry) => {
            const folder = entry.kind === 'directory'
            const path = joinPath(dir, entry.name)
            const Icon = folder
              ? Folder
              : {
                  image: FileImage,
                  html: FileCode,
                  markdown: FileText,
                  text: FileText,
                  other: File,
                }[viewKind(entry.name)]
            const current = selected === entry.name
            return (
              <div
                className="file-row"
                key={entry.name}
                role="listitem"
                aria-current={current ? true : undefined}
                ref={current ? hit : undefined}
              >
                <button
                  className="entry-name"
                  title={entry.name}
                  aria-label={(folder ? '进入 ' : '打开 ') + entry.name}
                  onClick={() => open({ path, folder })}
                >
                  <Icon weight={folder ? 'duotone' : 'regular'} />
                  <span>{entry.name}</span>
                  {folder ? <CaretRight /> : <small>{size(entry.size)}</small>}
                </button>
                {!folder && (
                  <button
                    title="下载"
                    aria-label={'下载 ' + entry.name}
                    onClick={() => download(path)}
                  >
                    <DownloadSimple />
                  </button>
                )}
                <CopyButton
                  text={displayFilePath(project, path)}
                  label={'复制路径 ' + entry.name}
                />
              </div>
            )
          })
        )}
      </div>
      {!!page?.total && (
        <div className="file-count">
          {page.total > page.entries.length && (
            <button disabled={!page.offset} onClick={() => at(Math.max(0, page.offset - 100))}>
              上一页
            </button>
          )}
          <span>
            {page.total > page.entries.length
              ? page.offset + 1 + '–' + (page.offset + page.entries.length) + ' / '
              : ''}
            {page.total} 项
          </span>
          {page.total > page.entries.length && (
            <button
              disabled={page.offset + page.entries.length >= page.total}
              onClick={() => at(page.offset + page.entries.length)}
            >
              下一页
            </button>
          )}
        </div>
      )}
    </>
  )
}

export default function ProjectFiles({
  target,
  project,
  open,
  close,
}: {
  target: FileIntent
  project: Project
  open: (intent: FileIntent) => void
  close: () => void
}) {
  const [large, expand] = useState(false)
  const [status, note] = useState('')
  const [issue, fail] = useState('')
  const current = useRef<AbortController | null>(null)
  const panel = useRef<HTMLElement>(null)
  const bar = useRef<HTMLElement>(null)
  const browsing = target.folder || target.locate || target.download
  const dir = target.folder ? target.path : parentPath(target.path)
  const segments = dir ? dir.split('/') : []
  const name = fileName(target.path)
  async function download(path: string) {
    current.current?.abort()
    const ctrl = new AbortController()
    current.current = ctrl
    note('正在下载…')
    fail('')
    try {
      const blob = await fileContent(project.id, path, false, ctrl.signal)
      if (ctrl.signal.aborted) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName(path)
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      note('已交给浏览器下载 · ' + link.download)
    } catch (e) {
      if (!ctrl.signal.aborted) {
        note('')
        fail(errorText(e))
      }
    }
  }
  useEffect(() => {
    if (target.download) void download(target.path)
    else {
      note('')
      fail('')
    }
    if (bar.current) bar.current.scrollLeft = bar.current.scrollWidth
    panel.current?.focus({ preventScroll: true })
    return () => {
      current.current?.abort()
    }
  }, [target, project.id])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || document.querySelector('dialog[open],.picker-popup')) return
      if (large) expand(false)
      else close()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [large, close])
  const listing = target.download ? { ...target, locate: true } : target
  return (
    <aside
      className={'project-files' + (browsing ? '' : ' showing') + (large ? ' expanded' : '')}
      ref={panel}
      aria-label="项目文件"
      tabIndex={-1}
    >
      <div className="file-head">
        <div>
          <b title={browsing ? '项目文件' : name}>{browsing ? '项目文件' : name}</b>
        </div>
        <button
          aria-label={large ? '还原面板' : '放大面板'}
          title={large ? '还原面板' : '放大面板'}
          onClick={() => expand(!large)}
        >
          {large ? <ArrowsInSimple /> : <ArrowsOutSimple />}
        </button>
        <button aria-label="关闭项目文件" title="关闭项目文件" onClick={close}>
          <X />
        </button>
      </div>
      <nav className="file-trail" ref={bar} aria-label="项目文件路径">
        <button onClick={() => open({ path: '', folder: true })} title={project.path}>
          <FolderOpen />
          {project.name}
        </button>
        {segments.map((segment, i) => (
          <button
            key={i}
            onClick={() => open({ path: segments.slice(0, i + 1).join('/'), folder: true })}
          >
            <CaretRight />
            {segment}
          </button>
        ))}
      </nav>
      {issue && (
        <p role="alert" className="file-status">
          {issue}
        </p>
      )}
      {status && (
        <p role="status" className="file-status">
          {status}
        </p>
      )}
      {browsing ? (
        <FolderList
          key={JSON.stringify(listing)}
          target={listing}
          project={project}
          open={open}
          download={download}
        />
      ) : (
        <Preview
          key={JSON.stringify(target)}
          target={target}
          project={project}
          open={open}
          download={download}
        />
      )}
    </aside>
  )
}

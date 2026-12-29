import { useState } from 'react'
import { FileText, LinkSimple, Plus, X } from '@phosphor-icons/react'
import { categories, Entry, name } from './Research'
import { Dialog } from './Panels'
import { ProjectDialog } from './Workspace'
import type { Project, Summary } from './library'
import { key, label, type Index, type Draft, type Link } from './space'

type Props = {
  info: Index
  edit: (op: string, args: object) => Promise<boolean>
  projects: Project[]
  chats: Summary[]
  model: string
  review: boolean
  readOnly: boolean
  filter: string
}
export function StudyRecords({
  info,
  edit,
  projects,
  chats,
  model,
  review,
  readOnly,
  filter,
}: Props) {
  const [adding, add] = useState(false)
  const [kind, choose] = useState('purpose')
  const entries = info.notes
  const rows = entries.filter(
    (n) =>
      (!review ||
        ['pending', 'review'].includes(n.status) ||
        (n.validity && n.validity !== 'current')) &&
      (!filter ||
        [n.text, name(n.kind), name(n.status)].some((t) =>
          t.toLowerCase().includes(filter.toLowerCase()),
        )),
  )
  return (
    <div className="research study-records">
      <div className="bar">
        <h2>{review ? '待复核' : '结构化记录'}</h2>
        <div className="grow" />
        {!readOnly && (
          <button className="outline" onClick={() => add(true)}>
            <Plus />
            新建记录
          </button>
        )}
      </div>
      {adding && !readOnly && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            void edit('add', {
              kind,
              text: form.get('text'),
              refs: form.getAll('refs'),
              pages: form.getAll('pages'),
            }).then((ok) => {
              if (ok) add(false)
            })
          }}
        >
          <label>
            记录类型
            <select value={kind} onChange={(e) => choose(e.target.value)}>
              {[...categories, 'relation'].map((k) => (
                <option key={k} value={k}>
                  {name(k)}
                </option>
              ))}
            </select>
          </label>
          <label>
            记录内容
            <textarea
              required
              maxLength={480}
              rows={3}
              name="text"
              placeholder={
                kind === 'field' ? '名称 = 数值 单位' : '一个条件或判断写成一条，便于逐条追溯。'
              }
            />
          </label>
          {entries.length > 0 && (
            <details>
              <summary>选择依据</summary>
              {entries
                .filter((n) => ['active', 'confirmed', 'pending'].includes(n.status))
                .map((n) => (
                  <label key={n.id} className="study-check">
                    <input type="checkbox" name="refs" value={n.id} />
                    {n.text}
                  </label>
                ))}
            </details>
          )}
          {info.pages.length > 0 && (
            <details>
              <summary>引用笔记</summary>
              {info.pages.map((p) => (
                <label key={p.id} className="study-check">
                  <input type="checkbox" name="pages" value={p.id} />
                  {p.title}
                </label>
              ))}
            </details>
          )}
          <p>仅保存在本机。授权按记录、接收方、模型和时限分别管理。</p>
          <div className="bar">
            <button className="r-submit">保存记录</button>
            <button type="button" onClick={() => add(false)}>
              取消
            </button>
          </div>
        </form>
      )}
      {!rows.length && !adding && (
        <p>{review ? '暂无待复核记录。' : '这里可以单独记录研究目的、条件、依据和结论。'}</p>
      )}
      <fieldset disabled={readOnly}>
        {rows.map((row) => (
          <Entry
            key={row.id}
            {...{ row, projects, chats, model }}
            edit={(op, args) => edit(op, args || {})}
            info={{
              entries,
              studies: info.studies,
              connected: info.connected,
              space: true,
              pages: info.pages,
            }}
          />
        ))}
      </fieldset>
    </div>
  )
}

export function NoteLinks({
  info,
  page,
  change,
  open,
  readOnly,
}: {
  info: Index
  page: Draft
  change: (links: Link[]) => void
  open: (id: string) => void
  readOnly: boolean
}) {
  const [dialog, show] = useState<'pick' | 'file'>()
  const [query, filter] = useState('')
  const add = (link: Link) => {
    if (!page.links.some((x) => key(x) === key(link))) change([...page.links, link])
    show(undefined)
    filter('')
  }
  const groups: { title: string; links: Link[] }[] = [
    { title: '研究记录', links: info.notes.map((n) => ({ type: 'note', id: n.id })) },
    {
      title: '本课题笔记',
      links: info.pages.filter((p) => p.id !== page.id).map((p) => ({ type: 'page', id: p.id })),
    },
    {
      title: '已关联项目中的专业工程',
      links: info.documents.map((d) => ({ type: 'document', id: d.id })),
    },
  ]
  return (
    <div className="study-links">
      {!readOnly && (
        <button className="text" onClick={() => show('pick')}>
          <LinkSimple />
          添加引用
        </button>
      )}
      {page.links.map((link) => (
        <div key={key(link)} className="study-link">
          {link.type === 'page' ? (
            <button onClick={() => open(link.id)}>{label(info, link)}</button>
          ) : (
            <span>
              {link.type === 'note' ? '记录' : link.type === 'file' ? '本机文件' : '工程'} ·{' '}
              {label(info, link)}
            </span>
          )}
          {!readOnly && (
            <button
              className="icon"
              aria-label="移除引用"
              onClick={() => change(page.links.filter((l) => key(l) !== key(link)))}
            >
              <X />
            </button>
          )}
        </div>
      ))}
      {dialog === 'pick' && (
        <Dialog title="添加引用" close={() => show(undefined)}>
          <div className="study-form study-pick">
            <input
              type="search"
              aria-label="搜索引用"
              value={query}
              placeholder="笔记、记录或工程"
              onChange={(e) => filter(e.target.value)}
            />
            <button className="outline" onClick={() => show('file')}>
              <FileText />
              本机文件或文件夹
            </button>
            {groups.map((g) => (
              <div key={g.title}>
                <h3>{g.title}</h3>
                {!g.links.length && <small>暂无可引用内容</small>}
                {g.links
                  .filter((l) => label(info, l).toLowerCase().includes(query.toLowerCase()))
                  .map((l) => (
                    <button key={key(l)} onClick={() => add(l)}>
                      {label(info, l)}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        </Dialog>
      )}
      {dialog === 'file' && (
        <ProjectDialog
          close={() => show('pick')}
          reference={{ projects: [], select: (path) => add({ type: 'file', path }) }}
        />
      )}
    </div>
  )
}

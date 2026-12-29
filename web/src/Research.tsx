import { useEffect, useState, type ReactNode } from 'react'
import { ArrowClockwise, Check, LinkSimple, Plus } from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { request, type Conversation, type Project, type Summary, type Choice } from './library'
import type { Control } from './session'
import './research.css'

const labels: Record<string, string> = {
  purpose: '研究目的',
  task: '任务',
  constraint: '研究约定',
  identity: '样品与关系',
  condition: '实验条件',
  hypothesis: '假设',
  inference: '推断',
  evidence: '证据',
  counter: '反证',
  decision: '判断',
  failure: '失败原因',
  question: '未决问题',
  relation: '关联建议',
  field: '单项派生字段',
  plugin: '工程依据',
  researcher: '研究者原话',
  model: '模型整理',
  manual: '研究者录入',
  active: '记录中',
  pending: '待验证',
  confirmed: '研究者已确认',
  review: '待复核',
  rejected: '已否决',
  withdrawn: '已撤销',
  superseded: '已修订',
  unavailable: '无法复核',
  unverified: '版本待核',
  stale: '已失效',
  current: '版本有效',
  discover: '仅发现',
  cite: '引用原文',
  read: '读这一条',
  paused: '已暂停',
  ended: '已结束',
  archived: '已归档',
}
export const categories = [
  'purpose',
  'task',
  'constraint',
  'identity',
  'condition',
  'hypothesis',
  'inference',
  'evidence',
  'counter',
  'decision',
  'failure',
  'question',
  'field',
]
export const name = (v: string) => labels[v] || v
type Grant = {
  id: number
  target: string
  mode: string
  expires: number
  excerpt: string
  current: boolean
}
type Item = {
  id: string
  kind: string
  status: string
  source: string
  text: string
  validity?: string
  access?: string
  refs?: string[]
}
export type Row = Item & {
  chat?: string
  pages?: { page: string; revision: number }[]
  local: boolean
  at?: number
  study?: string
  previous?: string
  reason?: string
  current: boolean
  created: number
  grants: Grant[]
}
type Info = {
  session: {
    phase: string
    enabled: number
    epoch: number
    study: string | null
    archived: number
    projectId: string
  }
  usage?: { input: number; cached: number; output: number; reports: number; tools: number }
  connected: boolean
  entries: Row[]
  received: Item[]
  suggestions: { note: string; study?: string }[]
  studies: {
    id: string
    name: string
    archived: number
    members: Pick<Summary, 'id' | 'title' | 'projectId'>[]
  }[]
  retire: string[]
}
type Props = {
  chat: Conversation
  projects: Project[]
  chats: Summary[]
  choice?: Choice
  state: () => Control
  close: () => void
  changed: (ids: string[], project: string) => void
  running: boolean
}
type Edit = (op: string, args?: object) => Promise<boolean>
function options(values: string[]) {
  return values.map((v) => (
    <option key={v} value={v}>
      {name(v)}
    </option>
  ))
}
function Send({ children }: { children: ReactNode }) {
  return (
    <button className="r-submit" type="submit">
      {children}
    </button>
  )
}
function GrantForm({
  projects,
  chats,
  save,
  model,
}: {
  projects: Project[]
  chats: Summary[]
  save: Edit
  model: string
}) {
  const [mode, choose] = useState('discover')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const values = new FormData(e.currentTarget)
        const [key, id] = String(values.get('scope')).split(':')
        const hours = Number(values.get('hours'))
        void save('grant', {
          target: { [key]: id },
          mode,
          excerpt: values.get('excerpt'),
          expires: hours ? Date.now() + hours * 3600000 : 0,
        })
      }}
    >
      <label>
        允许谁使用
        <select name="scope" defaultValue="" required>
          <option value="" disabled>
            选择项目或单条对话
          </option>
          <optgroup label="项目内的全部对话">
            {projects.map((p) => (
              <option key={p.id} value={'project:' + p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="指定对话">
            {chats.map((c) => (
              <option key={c.id} value={'chat:' + c.id}>
                {projects.find((p) => p.id === c.projectId)?.name || '独立'} · {c.title}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <div className="r-fields">
        <label>
          使用范围
          <select name="mode" value={mode} onChange={(e) => choose(e.target.value)}>
            {options(['discover', 'cite', 'read'])}
          </select>
        </label>
        <label>
          有效期
          <select name="hours" defaultValue="24">
            <option value="1">1 小时</option>
            <option value="24">24 小时</option>
            <option value="0">直到撤销</option>
          </select>
        </label>
      </div>
      {mode === 'cite' && (
        <label>
          只引用这段连续原文
          <input name="excerpt" maxLength={200} required />
        </label>
      )}
      <p>
        只对当前账号的 {model} 生效。
        {mode === 'discover'
          ? '只提供编号和类别。'
          : mode === 'cite'
            ? '接收方可将选段发给模型。'
            : '接收方可将这一条内容发给模型。'}
        不开放文件和工程操作，也不能转授。
      </p>
      <Send>确认授权</Send>
    </form>
  )
}
export function Entry({
  row,
  info,
  edit,
  projects,
  chats,
  model,
}: {
  row: Row
  info: {
    entries: Row[]
    studies: { id: string; name: string }[]
    connected: boolean
    space?: boolean
    pages?: { id: string; title: string }[]
  }
  edit: Edit
  projects: Project[]
  chats: Summary[]
  model: string
}) {
  const [action, set] = useState('')
  const save: Edit = async (op, args) => {
    const done = await edit(op, { ...args, id: row.id, expected: row.status })
    if (done) set('')
    return done
  }
  const which = (target: string) =>
    target.startsWith('p:')
      ? '项目 · ' + projects.find((p) => p.id === target.slice(2))?.name
      : '对话 · ' + chats.find((c) => c.id === target.slice(2))?.title
  const live = ['active', 'confirmed', 'pending'].includes(row.status)
  const checked = !row.validity || row.validity === 'current'
  const tag = row.validity || row.status
  const pending = ['review', 'pending'].includes(row.status)
  const toggle = (id: string, title: string) => (
    <button aria-pressed={action === id} onClick={() => set(action === id ? '' : id)}>
      {title}
    </button>
  )
  const ref = (id: string) => info.entries.find((n) => n.id === id)?.text || '已删除的记录'
  return (
    <details className="r-record">
      <summary>
        <span>
          {name(row.kind)}{' '}
          <small> · {row.source === 'plugin' ? '插件回执' : name(row.source)}</small>
        </span>
        <span className={!live || !checked || pending ? 'r-flag' : 'r-state'}>{name(tag)}</span>
        <span className="r-text">{row.text}</span>
      </summary>
      <p>
        #{row.id.slice(0, 8)} · {new Date(row.created).toLocaleString()}{' '}
        {row.at !== undefined && ' · 第 ' + (row.at + 1) + ' 条消息'}
        {row.study && ' · ' + info.studies.find((x) => x.id === row.study)?.name}
        {row.local ? ' · 仅本机' : !row.current && ' · 其他模型或账号'}
      </p>
      {row.chat && info.space && (
        <p>来源对话　{chats.find((c) => c.id === row.chat)?.title || '本机历史对话'}</p>
      )}
      {row.pages?.map((p) => (
        <p key={p.page}>
          引用笔记　{info.pages?.find((x) => x.id === p.page)?.title} · 修订 {p.revision}
        </p>
      ))}
      {row.reason && <p>理由　{row.reason}</p>}
      {row.previous && <p>修订自　{ref(row.previous)}</p>}
      {row.refs?.map((id) => (
        <p key={id}>依据　{ref(id)}</p>
      ))}
      <div className="r-actions">
        {live && checked && row.status !== 'confirmed' && row.kind !== 'plugin' && (
          <button onClick={() => void save('confirm')}>
            <Check />
            确认
          </button>
        )}
        {!['withdrawn', 'superseded'].includes(row.status) &&
          row.kind !== 'plugin' &&
          (info.connected || row.local) &&
          toggle('correct', '纠正')}
        {(live || row.status === 'review') && toggle('reject', '否决')}
        {live && <button onClick={() => void save('withdraw')}>撤销</button>}
        {info.connected && live && checked && !pending && toggle('grant', '授权')}
        {info.space
          ? live && <button onClick={() => void save('review')}>标为待复核</button>
          : toggle('delete', '删除')}
      </div>
      {action === 'grant' && (
        <GrantForm projects={projects} chats={chats} save={save} model={model} />
      )}
      {action === 'delete' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save('delete')
          }}
        >
          <p>删除这条记录并撤回授权，相关判断转为待复核。聊天历史仍可见。删除后无法在此恢复。</p>
          <Send>确定删除</Send>
        </form>
      )}
      {(action === 'correct' || action === 'reject') && (
        <form
          key={action}
          onSubmit={(e) => {
            e.preventDefault()
            const value = new FormData(e.currentTarget).get('body')
            void save(action, action === 'correct' ? { text: value } : { reason: value })
          }}
        >
          <label>
            {action === 'correct'
              ? row.local
                ? '新版本保存在本机，旧授权不继承'
                : '新内容将提供给当前模型，旧版留在本机'
              : '否决理由，仅保存在本机'}
            <input
              name="body"
              required
              maxLength={480}
              defaultValue={action === 'correct' ? row.text : ''}
            />
          </label>
          <Send>{action === 'correct' ? '保存修订' : '确认否决'}</Send>
        </form>
      )}
      {row.grants.map((g) => (
        <div className="r-grant" key={g.id}>
          <span>
            {which(g.target)} · {name(g.mode)} {g.excerpt} ·{' '}
            {g.expires
              ? Date.now() < g.expires
                ? new Date(g.expires).toLocaleString() + ' 到期'
                : '已过期'
              : '长期'}{' '}
            {!g.current && ' · 其他模型或账号'}
          </span>
          <button onClick={() => void save('revoke', { grant: g.id })}>撤回授权</button>
        </div>
      ))}
    </details>
  )
}

export default function Research({
  chat,
  projects,
  chats,
  choice,
  state,
  close,
  changed,
  running,
}: Props) {
  const [info, show] = useState<Info>()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [hint, report] = useState('')
  const [filter, select] = useState('all')
  const [tab, open] = useState('notes')
  const [adding, add] = useState(false)
  const [category, selectCategory] = useState('purpose')
  const model = (choice || chat).model || 'ChatGPT'
  const load = (op: string, args: object = {}, signal?: AbortSignal) =>
    request<Info>(
      {
        action: 'research',
        conversationId: chat.id,
        projectId: chat.projectId,
        provider: (choice || chat).provider,
        model: (choice || chat).model,
        epoch: info?.session.epoch,
        state: state(),
        op,
        ...args,
      },
      false,
      false,
      signal,
    )
  useEffect(() => {
    const controller = new AbortController()
    load('view', {}, controller.signal)
      .then(show)
      .catch((e) => {
        if (!controller.signal.aborted) warn(e.message)
      })
    return () => controller.abort()
  }, [chat.id])
  const edit: Edit = async (op, args) => {
    if (busy) return false
    lock(true)
    warn('')
    report('')
    try {
      const next = await load(op, args)
      show(next)
      if (op !== 'view') {
        changed(next.retire, next.session.projectId)
        const channel = new BroadcastChannel('sps-library')
        channel.postMessage('changed')
        channel.close()
      }
      report(
        op === 'view'
          ? '已刷新'
          : op === 'forget'
            ? '已清空窗口的恢复记录和临时任务，保留研究记录和聊天显示'
            : '已更新研究记录',
      )
      return true
    } catch (e) {
      warn(e instanceof Error ? e.message : '本机操作失败')
      return false
    } finally {
      lock(false)
    }
  }
  const s = info?.session
  const study = info?.studies.find((x) => x.id === s?.study)
  const entries = info?.entries || []
  const records = entries.filter(
    (n) =>
      filter === 'all' ||
      (filter === 'pending'
        ? n.status === 'pending' ||
          n.status === 'review' ||
          (n.validity && n.validity !== 'current')
        : filter === 'grants'
          ? n.grants.length
          : n.kind === filter),
  )
  const project = (id: string) => projects.find((p) => p.id === id)?.name || '独立对话'
  const purpose = entries.find(
    (n) =>
      n.kind === 'purpose' &&
      n.current &&
      ['active', 'confirmed', 'pending'].includes(n.status) &&
      !n.validity &&
      !info?.studies.find((t) => t.id === n.study)?.archived,
  )
  return (
    <Dialog close={close} title="研究记录" locked={busy}>
      <div className="research">
        <div className="r-context">
          <span>
            {project(chat.projectId)} · {model}
          </span>
          <button aria-label="刷新研究记录" onClick={() => void edit('view')}>
            <ArrowClockwise />
          </button>
        </div>
        {error && <div role="alert">{error}</div>}
        {running && (
          <p className="r-flag">当前任务正在运行。撤回授权或修订依据时，会停止受影响的任务。</p>
        )}
        {info && s && (
          <fieldset disabled={busy}>
            <nav aria-label="研究记录视图">
              {Object.entries({ notes: '本对话', links: '课题与任务', received: '获准引用' }).map(
                ([key, title]) => (
                  <button key={key} aria-pressed={tab === key} onClick={() => open(key)}>
                    {title}
                    {key === 'links' && info.suggestions.length > 0 ? (
                      <span aria-label="有待处理建议"> · {info.suggestions.length}</span>
                    ) : null}
                  </button>
                ),
              )}
            </nav>
            {!s.enabled || s.archived || s.phase !== 'active' ? (
              <p className="r-flag">记忆暂停使用，历史留在本机。可在「课题与任务」中恢复。</p>
            ) : (
              purpose && (
                <div className="r-purpose">
                  <b>研究目的{purpose.status === 'pending' ? ' · 待验证' : ''}</b>
                  {purpose.text}
                </div>
              )
            )}
            {tab === 'links' && (
              <>
                {info.suggestions.map((hint) => {
                  const suggested = info.studies.find((t) => t.id === hint.study)
                  return (
                    <div className="r-purpose" key={hint.note}>
                      <b>助手建议核对关联 · #{hint.note.slice(0, 8)}</b>
                      {suggested ? (
                        <button onClick={() => void edit('link', { study: suggested.id })}>
                          关联到「{suggested.name}」
                        </button>
                      ) : (
                        '来源对话还没有课题，可在本机选择关联。'
                      )}
                      <button onClick={() => void edit('dismiss', { note: hint.note })}>
                        忽略建议
                      </button>
                    </div>
                  )
                })}
                <h3>当前课题</h3>
                <select
                  aria-label="关联课题"
                  value={s.study || ''}
                  onChange={(e) => void edit('link', { study: e.target.value || null })}
                >
                  <option value="">不关联课题</option>
                  {info.studies.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.name}
                      {t.archived ? ' · 已归档' : ''}
                    </option>
                  ))}
                </select>
                {study && (
                  <>
                    {study.members.map((m) => (
                      <div className="r-member" key={m.id}>
                        <LinkSimple />
                        {project(m.projectId)} · {m.id === chat.id ? '当前对话' : m.title}
                      </div>
                    ))}
                    <button
                      onClick={() =>
                        void edit('archiveStudy', { study: study.id, archived: !study.archived })
                      }
                    >
                      {study.archived ? '重新激活课题' : '归档整个课题'}
                    </button>
                  </>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const f = e.currentTarget
                    void edit('createStudy', { name: new FormData(f).get('name') }).then((done) => {
                      if (done) f.reset()
                    })
                  }}
                >
                  <label>
                    新课题
                    <input
                      name="name"
                      required
                      maxLength={100}
                      placeholder="课题名仅用于本机整理"
                    />
                  </label>
                  <Send>建立并关联</Send>
                </form>
                {!chat.projectId && projects.length > 0 && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      void edit('move', {
                        projectIdNext: new FormData(e.currentTarget).get('project'),
                      })
                    }}
                  >
                    <label>
                      将独立对话归入项目
                      <select name="project" defaultValue="" required>
                        <option value="" disabled>
                          选择项目
                        </option>
                        {projects.map((p) => (
                          <option value={p.id} key={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p>
                      保留对话和本机记录，清空近期模型上下文和原引用授权。之后可使用该项目的工作副本与工作台。
                    </p>
                    <Send>确认归入项目</Send>
                  </form>
                )}
                <h3>本对话的任务</h3>
                <select
                  aria-label="任务阶段"
                  value={s.phase}
                  onChange={(e) => void edit('phase', { phase: e.target.value })}
                >
                  {options(['active', 'paused', 'ended', 'archived'])}
                </select>
                <p>暂停后停止共享，重新激活会恢复有效授权。</p>
                <div className="r-actions">
                  <button onClick={() => void edit('enable', { enabled: !s.enabled })}>
                    {s.enabled ? '停用本对话记忆' : '启用本对话记忆'}
                  </button>
                  <button onClick={() => void edit('forget')}>清空模型近期问答</button>
                </div>
                {info.usage && (
                  <details className="r-usage">
                    <summary>上轮用量</summary>
                    <dl>
                      <div>
                        <dt>输入</dt>
                        <dd>{info.usage.input.toLocaleString()} tokens</dd>
                      </div>
                      <div>
                        <dt>其中缓存</dt>
                        <dd>{info.usage.cached.toLocaleString()} tokens</dd>
                      </div>
                      <div>
                        <dt>输出</dt>
                        <dd>{info.usage.output.toLocaleString()} tokens</dd>
                      </div>
                      <div>
                        <dt>用量报告</dt>
                        <dd>{info.usage.reports} 次</dd>
                      </div>
                      <div>
                        <dt>研究工具调用</dt>
                        <dd>{info.usage.tools} 次</dd>
                      </div>
                    </dl>
                  </details>
                )}
              </>
            )}
            {tab === 'notes' && (
              <>
                <div className="r-context">
                  <select
                    aria-label="筛选研究记录"
                    value={filter}
                    onChange={(e) => select(e.target.value)}
                  >
                    <option value="all">全部记录 · {entries.length}</option>
                    <option value="pending">待核验与失效</option>
                    <option value="grants">已授权</option>
                    {options([...categories, 'relation', 'plugin'])}
                  </select>
                  <button
                    onClick={() => {
                      selectCategory('purpose')
                      add(!adding)
                    }}
                  >
                    {adding ? (
                      '取消录入'
                    ) : (
                      <>
                        <Plus />
                        补充记录
                      </>
                    )}
                  </button>
                </div>
                {adding && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      const values = new FormData(e.currentTarget)
                      void edit('add', {
                        kind: values.get('kind'),
                        text: values.get('text'),
                        localOnly: values.get('scope') !== 'model',
                      }).then((done) => {
                        if (done) {
                          add(false)
                          select('all')
                        }
                      })
                    }}
                  >
                    <label>
                      类别
                      <select
                        name="kind"
                        value={category}
                        onChange={(e) => selectCategory(e.target.value)}
                      >
                        {options(categories)}
                      </select>
                    </label>
                    <label>
                      研究陈述
                      <input
                        name="text"
                        maxLength={480}
                        required
                        placeholder={
                          category === 'field'
                            ? '例如 变化率 = 4.2 %'
                            : '一项条件、一条依据或一个问题'
                        }
                      />
                    </label>
                    {category !== 'field' && info.connected && (
                      <label>
                        可见范围
                        <select name="scope" defaultValue="model">
                          <option value="model">当前账号的 {model} 在本对话中可用</option>
                          <option value="local">仅存本机</option>
                        </select>
                      </label>
                    )}
                    <p>
                      {category === 'field' && '只录入一项派生量，先保留在本机。需要时可单独授权。'}
                      请勿粘贴原始读数或整张结果表。
                    </p>
                    <Send>保存记录</Send>
                  </form>
                )}
                {!info.connected && <p>未接入当前模型账号。新记录仅存本机。</p>}
                {!records.length && !adding && (
                  <p>{entries.length ? '没有符合筛选条件的记录。' : '还没有研究记录。'}</p>
                )}
                {records.map((row) => (
                  <Entry key={row.id} {...{ row, info, edit, projects, chats, model }} />
                ))}
              </>
            )}
            {tab === 'received' && (
              <>
                {info.received.length === 0 && (
                  <p>
                    {info.connected
                      ? '当前模型没有获准引用的记录。授权撤回后，旧回复仍可见。'
                      : '连接模型后可查看获准引用的记录。'}
                  </p>
                )}
                {info.received.map((n) => (
                  <div className="r-purpose" key={n.id}>
                    <b>
                      {name(n.kind)} · {name(n.access!)} · #{n.id.slice(0, 8)}
                    </b>
                    {n.text || (n.validity ? name(n.validity) : '仅能发现这条记录')}
                  </div>
                ))}
              </>
            )}
          </fieldset>
        )}
        <div className="r-hint" role="status">
          {hint}
        </div>
      </div>
    </Dialog>
  )
}

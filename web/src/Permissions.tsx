import { useEffect, useState, useRef, useCallback } from 'react'
import {
  Check,
  CaretDown,
  HandPalm,
  ShieldCheck,
  Lightning,
  Key,
  Package,
} from '@phosphor-icons/react'
import { request } from './library'
import type { Approval, Mode } from './session'
import { QuickMenu } from './Conversation'
import './permissions.css'

const modes = {
  restricted: ['受限制', '新范围和改动由你确认', HandPalm],
  auto: ['自动审批', '独立审核，有疑问时询问你', ShieldCheck],
  autonomous: ['自主执行', '在已委托范围内连续操作', Lightning],
} as const
const order = Object.keys(modes) as Mode[]
const decisions: Record<string, string> = {
  allow: '允许',
  deny: '拒绝',
  ask: '转人工',
  requested: '请求审核',
  committed: '已生效',
  revoke: '已撤销',
  shorten: '已缩短',
  once: '允许一次',
  task: '本次任务',
  project: '当前项目 · 30 天',
  always: '长期允许',
  completed: '完成',
  failed: '失败',
}
const labels: Record<string, string> = {
  edit: '修改工程',
  write: '写回',
  overwrite: '替换文件',
  manage: '管理插件',
  install: '安装',
  input: '本机输入',
  output: '写入结果',
  read: '查看',
  external: '外部资源',
  source: '插件来源',
  compute: '本机计算',
  plugin_call: '插件操作',
  publish: '发布',
  derived: '派生字段',
}
const sources: Record<string, string> = {
  human: '手动',
  reviewer: '独立审核',
  grant: '已授权',
  policy: '本机规则',
  host: '工作台',
}
export const capabilities: Record<string, string> = {
  input: '打开指定文件',
  output: '保存和导出',
  compute: '本机计算',
}
type Snapshot = {
  mode: Mode
  override?: Mode
  defaultMode: Mode
  retire: string[]
  grants: { id: string; target: string; label: string; duration: string; expires: number }[]
  history: {
    time: number
    plugin: string
    actor: string
    kind: string
    source: string
    result: string
    target: string
  }[]
}
export function usePermissions(projectId: string, retire: (ids: string[]) => void) {
  const [value, set] = useState<Snapshot>()
  const [error, report] = useState('')
  const [busy, wait] = useState(false)
  const ref = useRef(retire)
  ref.current = retire
  const seq = useRef(0)
  const bus = useRef<BroadcastChannel | null>(null)
  const change = useCallback(
    async (op = 'view', fields: object = {}) => {
      const key = ++seq.current
      if (op !== 'view') wait(true)
      try {
        const result = await request<Snapshot>({ action: 'permissions', op, projectId, ...fields })
        if (op !== 'view') {
          ref.current(result.retire)
          bus.current?.postMessage(result.retire)
        }
        if (key === seq.current) {
          set(result)
          report('')
        }
      } catch (e) {
        if (key === seq.current) report(e instanceof Error ? e.message : '无法读取权限。')
      } finally {
        if (key === seq.current) wait(false)
      }
    },
    [projectId],
  )
  useEffect(() => {
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('sps-permissions') : null
    bus.current = channel
    if (channel)
      channel.onmessage = (e) => {
        if (Array.isArray(e.data)) ref.current(e.data)
        void change()
      }
    set(undefined)
    void change()
    return () => {
      seq.current++
      channel?.close()
      bus.current = null
    }
  }, [change])
  return { value, error, change, busy }
}
type Policy = ReturnType<typeof usePermissions>
export function ModePicker({
  policy,
  disabled,
  settings,
}: {
  policy: Policy
  disabled: boolean
  settings: () => void
}) {
  const { value, change, busy } = policy
  const [name, , Icon] = modes[value?.mode ?? 'auto']
  return (
    <div className="mode-select">
      <QuickMenu
        title={'权限模式 · ' + (value ? name : '读取中')}
        icon={
          <>
            <Icon />
            <span>{value ? name : '权限'}</span>
            <CaretDown size={11} />
          </>
        }
      >
        {order.map((key) => {
          const [label, desc, Mark] = modes[key]
          return (
            <button
              key={key}
              disabled={disabled || busy || !value}
              aria-pressed={value?.mode === key}
              onClick={() => void change('mode', { mode: key })}
            >
              <Mark />
              <span>
                {label}
                <small>{desc}</small>
              </span>
              {value?.mode === key && <Check />}
            </button>
          )
        })}
        <button onClick={settings}>
          <Key />
          管理权限
        </button>
      </QuickMenu>
    </div>
  )
}
export function PermissionPanel({ policy, project }: { policy: Policy; project: string }) {
  const { value, error, change, busy } = policy
  useEffect(() => {
    void change()
  }, [change])
  return (
    <div className="policy-page">
      <h3>权限</h3>
      {error && <p role="alert">{error}</p>}
      {value && (
        <>
          <div className="setting-row">
            <label htmlFor="default-permissions">默认模式</label>
            <select
              id="default-permissions"
              value={value.defaultMode}
              disabled={busy}
              onChange={(e) => void change('mode', { mode: e.target.value, global: true })}
            >
              {order.map((m) => (
                <option key={m} value={m}>
                  {modes[m][0]}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <label htmlFor="project-permissions">{project}</label>
            <select
              id="project-permissions"
              value={value.override || 'inherit'}
              disabled={busy}
              onChange={(e) => void change('mode', { mode: e.target.value })}
            >
              <option value="inherit">跟随默认</option>
              {order.map((m) => (
                <option key={m} value={m}>
                  {modes[m][0]}
                </option>
              ))}
            </select>
          </div>
          <p>{modes[value.mode][1]}。切换模式或撤销授权会停止受影响的任务。</p>
          <h4>外部资源与插件</h4>
          {!value.grants.length && <p>当前没有保留的授权。</p>}
          {value.grants.map((g) => (
            <div key={g.id} className="grant-row">
              <div>
                <b>{g.label}</b>
                <p>{g.target}</p>
                <small>
                  {g.expires ? '有效至 ' + new Date(g.expires).toLocaleString() : '长期允许'}
                </small>
              </div>
              {g.duration === 'always' && (
                <button
                  disabled={busy}
                  onClick={() => void change('shorten', { id: g.id, duration: 'project' })}
                >
                  改为 30 天
                </button>
              )}
              <button
                className="outline"
                disabled={busy}
                onClick={() => void change('revoke', { id: g.id })}
              >
                撤销
              </button>
            </div>
          ))}
          <h4>近期操作</h4>
          {!value.history.length && <p>暂无记录。</p>}
          {value.history.map((h, i) => (
            <div className="grant-row" key={i} title={'本机引用 ' + h.target}>
              <div>
                {[h.plugin, labels[h.kind]].filter(Boolean).join(' · ')}
                <small>
                  {new Date(h.time).toLocaleString()} · {h.actor === 'agent' ? 'Agent' : '你'} ·{' '}
                  {sources[h.source]}
                </small>
              </div>
              <span>{decisions[h.result] || h.result}</span>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
export function ApprovalCard({
  message,
  answer,
  count,
}: {
  message: Approval
  answer: (choice: string) => void
  count: number
}) {
  const a = message.details
  const [choice, choose] = useState('once')
  const install = a.kind === 'install'
  const Icon = install ? Package : ShieldCheck
  const caption = install ? '安装并启用' : choice === 'once' ? '允许一次' : '允许'
  return (
    <section className="approval-card" role="group" aria-label="待审批">
      <header>
        <Icon />
        <strong>{a.label}</strong>
        {count > 1 && <small>还有 {count - 1} 项</small>}
      </header>
      {a.plugin && (
        <b>
          {a.displayName || a.plugin}
          {a.version ? ' · ' + a.version : ''}
        </b>
      )}
      {a.target !== a.plugin && (
        <p className="approval-target" dir="ltr">
          {a.target}
        </p>
      )}
      <p>{a.effect}</p>
      {(install || a.kind === 'manage') && a.permissions && (
        <small>{a.permissions.map((p) => capabilities[p]).join(' · ')}</small>
      )}
      {a.review && (
        <small>
          {a.reviewAvailable
            ? '自动审核未能确认，请你决定。'
            : '此连接暂不支持独立审核，请你决定。'}
        </small>
      )}
      {a.digest && (
        <details>
          <summary>安装信息</summary>
          <p>
            {a.plugin} ·{' '}
            {a.origin === 'local'
              ? '本地离线包'
              : a.origin === 'catalog'
                ? '本机软件源'
                : '本机插件'}{' '}
            · SHA-256
          </p>
          <code>{a.digest}</code>
        </details>
      )}
      <footer>
        {a.choices.length > 1 && (
          <select aria-label="授权有效期" value={choice} onChange={(e) => choose(e.target.value)}>
            {a.choices.map((k) => (
              <option key={k} value={k}>
                {k === 'once' ? '仅此操作' : decisions[k]}
              </option>
            ))}
          </select>
        )}
        <div className="grow" />
        <button className="outline" onClick={() => answer('deny')}>
          拒绝
        </button>
        <button className="primary" onClick={() => answer(choice)}>
          {caption}
        </button>
      </footer>
    </section>
  )
}

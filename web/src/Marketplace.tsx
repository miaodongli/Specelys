import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CaretRight,
  CircleNotch,
  DownloadSimple,
  HardDrives,
  MagnifyingGlass,
  Shield,
  SquaresFour,
  Trash,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { PluginIcon } from './PluginIcon'
import { forProject, preview, type Plugin, type PluginAction, type Preview } from './plugins'
import { capabilities } from './Permissions'
import type { Project } from './library'
import './marketplace.css'

import type { Replacement } from './plugins'

type Props = {
  plugins: Plugin[]
  busy: string
  error: string
  loading?: boolean
  project?: Project
  onAction: (
    id: string,
    action: PluginAction,
    scope?: string,
    digest?: string,
    disabled?: boolean,
  ) => Promise<boolean>
  onImport: (
    file: File,
    scope?: string,
    digest?: string,
    disabled?: boolean,
    replace?: Replacement,
  ) => Promise<boolean>
  onOpen: (plugin: Plugin) => void
  onBack: () => void
  initialId?: string
}

const actions = {
  all: '在所有工作台启用',
  update: '更新',
  install: '安装',
  enable: '启用',
  disable: '停用',
  uninstall: '卸载',
}

function packageSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '未提供'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (bytes >= 1000 && i < units.length - 1) {
    bytes /= 1000
    i++
  }
  return Number(bytes.toFixed(1)) + ' ' + units[i]
}

function incompatible(p: Plugin) {
  return !!p.broken
}

function PluginStatus({ plugin, project }: { plugin: Plugin; project?: Project }) {
  const { installed, enabled, available } = plugin
  return (
    <span className="mp-status" data-enabled={installed && enabled} aria-live="polite">
      {incompatible(plugin)
        ? '需要修复'
        : installed
          ? enabled
            ? !forProject(plugin, project?.id)
              ? '保留旧版范围限制'
              : plugin.update
                ? '可更新'
                : '已启用'
            : '已停用'
          : available
            ? '可安装'
            : '安装包不可用'}
    </span>
  )
}

function PluginDetails({ plugin }: { plugin: Plugin }) {
  const capabilities = [plugin.description]
  const labels: Record<string, string> = {
    compute: '隔离计算，禁止联网',
    input: '读取本次交付的文件',
    output: '按委托写入本机或项目',
  }
  const permissions = (plugin.permissions || []).map((p) => labels[p] || p)
  const [downloading, setDownloading] = useState(false)
  const [failure, report] = useState('')
  async function download() {
    report('')
    setDownloading(true)
    try {
      const response = await fetch('/api/plugins/download', {
        method: 'POST',
        headers: { 'X-SPS': 'workbench', 'Content-Type': 'application/json' },
        mode: 'same-origin',
        credentials: 'omit',
        redirect: 'error',
        body: JSON.stringify({ id: plugin.id }),
      })
      if (!response.ok) throw Error()
      const data = await response.blob()
      if (data.size !== plugin.size) throw Error()
      const link = document.createElement('a')
      link.href = URL.createObjectURL(data)
      link.download = plugin.id + '-' + plugin.version + '.tar.gz'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    } catch {
      report('下载未完成，请检查本机软件源。')
    } finally {
      setDownloading(false)
    }
  }
  return (
    <div className="mp-details">
      <div>
        <section>
          <h2>
            <SquaresFour />
            功能
          </h2>
          <ul>
            {capabilities.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
          {!capabilities.length && <p>未提供功能说明。</p>}
        </section>
        <section>
          <h2>
            <Shield />
            权限
          </h2>
          <ul>
            {permissions.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
          {!permissions.length && <p>安装后可查看声明。请只安装可信来源的插件。</p>}
        </section>
      </div>
      <dl>
        <dt>版本</dt>
        <dd>{plugin.version}</dd>
        {plugin.installed && (
          <>
            <dt>已安装版本</dt>
            <dd>{plugin.installedVersion}</dd>
          </>
        )}
        <dt>来源</dt>
        <dd>
          {plugin.available
            ? '本机软件源'
            : plugin.installed
              ? '本机已安装'
              : '本机软件源，缺少安装包'}
        </dd>
        <dt>安装包大小</dt>
        <dd>{packageSize(plugin.size)}</dd>
        <dt>工作台入口</dt>
        <dd>{plugin.name}</dd>
        {plugin.available && (
          <dd className="mp-package">
            <button className="text" onClick={download} disabled={downloading}>
              <DownloadSimple />
              {downloading ? '正在校验…' : '下载离线包'}
            </button>
            {failure && <div role="alert">{failure}</div>}
          </dd>
        )}
      </dl>
    </div>
  )
}

export default function Marketplace({
  plugins,
  project,
  busy,
  error,
  loading,
  onAction,
  onImport,
  onOpen,
  onBack,
  initialId,
}: Props) {
  const [check, showCheck] = useState<{
    info: Preview
    file?: File
    replace?: Replacement
    prior?: string
    action: 'install' | 'update'
  }>()
  const [scope, scopeTo] = useState('all')
  const [checking, setChecking] = useState(false)
  const [selected, select] = useState(initialId)
  const file = useRef<HTMLInputElement>(null)
  const [installed, showInstalled] = useState(false)
  const [query, search] = useState('')
  const [confirming, confirm] = useState(false)
  const [failed, report] = useState('')
  const [pending, setPending] = useState<{ id: string; action: PluginAction }>()
  const sending = useRef(false)
  const page = useRef<HTMLElement>(null)
  const position = useRef<{ id: string; top: number } | null>(null)
  const plugin = plugins.find((p) => p.id === selected)
  const active = pending?.id || busy
  const locked = !!active || !!loading || checking
  const term = query.trim().toLowerCase()
  const visible = plugins.filter(
    (p) =>
      (!installed || p.installed) &&
      [p.id, p.name, p.category, p.description, p.author].some((item) =>
        item?.toLowerCase().includes(term),
      ),
  )
  useEffect(() => {
    select(initialId)
    confirm(false)
    report('')
  }, [initialId])

  // Return to the same card in a long catalog, including keyboard navigation.
  useLayoutEffect(() => {
    const root = page.current
    if (!root || !position.current) return
    if (selected) {
      root.scrollTop = 0
      root.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true })
    } else {
      const { top, id } = position.current
      root.scrollTop = top
      const card = root.querySelector<HTMLButtonElement>('[data-plugin="' + CSS.escape(id) + '"]')
      const target = card || root.querySelector<HTMLButtonElement>('[aria-pressed=true]')
      target?.focus({ preventScroll: true })
      position.current = null
    }
  }, [selected])

  async function inspect(source: File | string, action: 'install' | 'update' = 'install') {
    if (locked) return
    report('')
    setChecking(true)
    try {
      const info = await preview(source)
      scopeTo('all')
      const current =
        typeof source === 'string'
          ? undefined
          : plugins.find((p) => p.installed && p.id === info.id)
      if (current) {
        const prior = current.installedVersion
        const before = prior?.split('.').map(Number)
        const after = info.version.split('.').map(Number)
        const changed = before?.findIndex((n, i) => n !== after[i]) ?? -1
        if (!current.generation || !before || changed < 0 || after[changed] <= before[changed])
          throw Error('已安装 ' + (prior || '此插件') + '，请提供同一插件的更高版本。')
        showCheck({
          info,
          action: 'update',
          file: source as File,
          prior,
          replace: { plugin: info.id, generation: current.generation },
        })
      } else showCheck({ info, action, file: typeof source === 'string' ? undefined : source })
    } catch (error) {
      report(error instanceof Error ? error.message : '插件检查失败。')
    } finally {
      setChecking(false)
    }
  }
  async function accept() {
    if (!check || locked) return
    const target = undefined
    showCheck(undefined)
    if (check.file) {
      if (await onImport(check.file, target, check.info.digest, scope === 'only', check.replace)) {
        showInstalled(true)
        search('')
      }
    } else await act(check.action, target, check.info.digest, scope === 'only')
  }
  async function act(action: PluginAction, target?: string, digest?: string, disabled?: boolean) {
    if (!plugin || locked || sending.current) return
    sending.current = true
    confirm(false)
    report('')
    setPending({ id: plugin.id, action })
    try {
      if (
        !(await onAction(
          plugin.id,
          action,
          scope === 'all' && action === 'install' ? undefined : target,
          digest,
          disabled,
        ))
      )
        report(actions[action] + '未完成，请重试。')
      else if (action === 'uninstall' && !plugin.available) select(undefined)
    } catch {
      report('无法连接 SPS 本机服务，请稍后重试。')
    } finally {
      sending.current = false
      setPending(undefined)
    }
  }
  function back() {
    if (!selected) return onBack()
    select(undefined)
    report('')
  }
  const issue = error || failed
  const currentName = plugins.find((item) => item.id === active)?.name || active
  return (
    <section
      className="marketplace"
      aria-label="插件市场"
      ref={page}
      onKeyDown={(e) => {
        if (selected && !confirming && !check && e.key === 'Escape') back()
      }}
    >
      <div className="mp-body">
        {selected ? (
          <button className="mp-back" onClick={back}>
            <ArrowLeft />
            返回插件市场
          </button>
        ) : (
          <>
            <div className="mp-heading">
              <button className="icon" aria-label="返回" title="返回" onClick={onBack}>
                <ArrowLeft />
              </button>
              <h1>插件市场</h1>
              <label className="mp-search">
                <MagnifyingGlass />
                <input
                  type="search"
                  aria-label="搜索插件"
                  placeholder="搜索插件"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
            </div>
            <div className="mp-line">
              <input
                hidden
                type="file"
                ref={file}
                aria-label="选择离线包"
                accept=".gz,.tgz"
                onChange={(e) => {
                  const pkg = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (pkg) void inspect(pkg)
                }}
              />
              <button className="outline" disabled={locked} onClick={() => file.current?.click()}>
                导入离线包
              </button>
              <div role="group" aria-label="插件列表" className="mp-tabs">
                <button aria-pressed={!installed} onClick={() => showInstalled(false)}>
                  市场
                </button>
                <button aria-pressed={installed} onClick={() => showInstalled(true)}>
                  已安装
                </button>
              </div>
              <span>
                <HardDrives />
                本机软件源
              </span>
            </div>
          </>
        )}
        {checking && (
          <div className="mp-progress" role="status">
            正在检查插件包…
          </div>
        )}
        {check && (
          <Dialog
            title={check.action === 'update' ? '确认更新' : '检查插件'}
            close={() => showCheck(undefined)}
          >
            <div className="package-check">
              <strong>
                {check.info.name} · {check.prior && check.prior + ' → '}
                {check.info.version}
              </strong>
              <p>
                {check.file ? '本地离线包 · ' + check.file.name : '本机软件源'}
                {check.info.author ? ' · ' + check.info.author : ''}
              </p>
              <div>
                {check.info.permissions.map((p) => (
                  <p key={p}>{capabilities[p]}</p>
                ))}
              </div>
              {check.action === 'install' ? (
                <label>
                  使用范围
                  <select
                    aria-label="安装范围"
                    value={scope}
                    onChange={(e) => scopeTo(e.target.value)}
                  >
                    <option value="all">所有工作台 · 不授予文件访问权</option>
                    <option value="only">仅安装，暂不启用</option>
                  </select>
                </label>
              ) : (
                <p>更新会影响使用此插件的所有工作台，保留原启用范围。</p>
              )}
              <details>
                <summary>来源与完整性</summary>
                <p>本机平台 {check.info.platform}。请核实插件来源。SHA-256 只用于核对内容。</p>
                <code>{check.info.digest}</code>
              </details>
              <div className="mp-confirm">
                <button className="outline" onClick={() => showCheck(undefined)}>
                  取消
                </button>
                <button className="primary" disabled={locked} onClick={() => void accept()}>
                  {check.action === 'update'
                    ? '确认更新'
                    : scope === 'only'
                      ? '仅安装'
                      : '安装并启用'}
                </button>
              </div>
            </div>
          </Dialog>
        )}
        {(active || loading) && (
          <div className="mp-progress" role="status">
            <CircleNotch className="spin" />
            {active
              ? '正在' + (pending ? actions[pending.action] : '处理') + ' ' + currentName + '…'
              : '正在读取插件…'}
          </div>
        )}
        {issue && !pending && <div role="alert">{issue}</div>}
        {selected ? (
          plugin ? (
            <article className="mp-profile" data-plugin-id={plugin.id}>
              <div className="mp-hero">
                <PluginIcon plugin={plugin} />
                <div className="mp-summary">
                  <h1 tabIndex={-1}>{plugin.name}</h1>
                  <div>{[plugin.author, plugin.category].filter(Boolean).join(' · ')}</div>
                </div>
                <PluginStatus plugin={plugin} project={project} />
              </div>
              <p>{plugin.description}</p>
              {plugin.projects && (
                <p className="mp-scope">
                  旧版安装仅允许指定项目使用。保留原限制，或由你选择在所有工作台启用。文件访问仍需单独授权。
                </p>
              )}
              <div className="mp-actions">
                {plugin.installed ? (
                  <>
                    {incompatible(plugin) ? (
                      <small>
                        {plugin.available ? '请卸载旧版后重新安装。' : '本机缺少兼容的安装包。'}
                      </small>
                    ) : plugin.enabled && !forProject(plugin, project?.id) ? (
                      <button className="primary" disabled={locked} onClick={() => act('all')}>
                        在所有工作台启用
                      </button>
                    ) : plugin.enabled ? (
                      <>
                        <button
                          className="primary"
                          disabled={locked}
                          onClick={() => onOpen(plugin)}
                        >
                          打开工作台
                        </button>
                        <button
                          className="outline"
                          disabled={locked}
                          onClick={() => act('disable')}
                        >
                          停用
                        </button>
                        {plugin.projects && (
                          <button className="outline" disabled={locked} onClick={() => act('all')}>
                            在所有工作台启用
                          </button>
                        )}
                      </>
                    ) : (
                      <button className="primary" disabled={locked} onClick={() => act('enable')}>
                        启用
                      </button>
                    )}
                    {plugin.update && plugin.available && (
                      <button
                        className="outline"
                        disabled={locked}
                        onClick={() => inspect(plugin.id, 'update')}
                      >
                        更新至 {plugin.version}
                      </button>
                    )}
                    <button className="mp-remove" disabled={locked} onClick={() => confirm(true)}>
                      <Trash />
                      卸载
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="primary"
                      disabled={locked || !plugin.available}
                      onClick={() => inspect(plugin.id)}
                    >
                      安装
                    </button>
                    {!plugin.available && <small>暂无可用的安装包。</small>}
                  </>
                )}
              </div>
              <PluginDetails plugin={plugin} />
              {confirming && plugin.installed && (
                <Dialog title={'卸载 ' + plugin.name} close={() => confirm(false)}>
                  <p>
                    卸载将关闭插件界面并撤下 Agent
                    操作。对话、已保存文件和本机恢复草稿会保留。恢复草稿需要重新安装相同的插件包。
                  </p>
                  <div className="mp-confirm">
                    <button className="outline" onClick={() => confirm(false)}>
                      取消
                    </button>
                    <button
                      className="mp-danger"
                      disabled={locked}
                      onClick={() => act('uninstall')}
                    >
                      确认卸载
                    </button>
                  </div>
                </Dialog>
              )}
            </article>
          ) : (
            !loading && !issue && <p className="mp-empty">本机软件源中没有此插件。</p>
          )
        ) : (
          <div className="mp-grid">
            {visible.map((p) => (
              <button
                key={p.id}
                className="mp-card"
                data-plugin={p.id}
                aria-label={p.name}
                onClick={() => {
                  position.current = { id: p.id, top: page.current?.scrollTop || 0 }
                  select(p.id)
                }}
              >
                <PluginIcon plugin={p} />
                <span className="mp-summary">
                  <span className="mp-name">
                    <strong>{p.name}</strong>
                    <PluginStatus plugin={p} project={project} />
                  </span>
                  <span className="mp-description">{p.description}</span>
                  <span>{[p.category, p.author].filter(Boolean).join(' · ')}</span>
                </span>
                <CaretRight />
              </button>
            ))}
            {!visible.length && !loading && !issue && (
              <div className="mp-empty" role="status">
                {term
                  ? '没有匹配的插件。'
                  : installed
                    ? '还没有安装插件。'
                    : '本机软件源中暂时没有插件。'}
                {term ? (
                  <button className="text" onClick={() => search('')}>
                    清空搜索
                  </button>
                ) : (
                  installed && (
                    <button className="text" onClick={() => showInstalled(false)}>
                      浏览市场
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

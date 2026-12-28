import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  changeAppearance,
  readAppearance,
  sizes,
  subscribeAppearance,
  type ThemeSetting,
} from './appearance'
import {
  ArrowClockwise,
  ArrowLeft,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  Database,
  GearSix,
  ShieldCheck,
  Info,
  MagnifyingGlass,
  Plus,
} from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { ProviderMark } from './ProviderMark'
import { account, type Account, type AccountAction, type Service } from './session'
import { connections, providers, serviceName, type Connection } from './library'
import manifest from '../../package.json'
import { CatSetting } from './brand/LabCat'
import './settings.css'

function Appearance() {
  const {
    mode,
    appearance: { fontSize: size },
  } = useSyncExternalStore(subscribeAppearance, readAppearance)
  const [failed, setFailed] = useState(false)
  function change(value: number | ThemeSetting) {
    setFailed(!changeAppearance(value))
  }
  return (
    <>
      <h3>通用设置</h3>
      <h4>外观</h4>
      <section className="appearance-box">
        <div className="setting-row">
          <label htmlFor="sps-theme">主题</label>
          <select
            id="sps-theme"
            value={mode}
            onChange={(e) => change(e.target.value as ThemeSetting)}
          >
            <option value="light">浅色</option>
            <option value="dark">深色</option>
            <option value="system">跟随系统</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <label htmlFor="answer-size">界面与对话字号</label>
          </div>
          <select id="answer-size" value={size} onChange={(e) => change(Number(e.target.value))}>
            {sizes.map((n) => (
              <option key={n} value={n}>
                {n} px
              </option>
            ))}
          </select>
        </div>
        <CatSetting />
        <div className="size-preview">
          <div className="setting-row">
            预览
            <button className="text" disabled={size === 16} onClick={() => change(16)}>
              恢复默认字号
            </button>
          </div>
          <span>项目工作台</span>
          <span>用 A、B、C 区分不同的样品。</span>
        </div>
      </section>
      {failed && <p role="alert">当前浏览器无法保存偏好，本次调整仅在本页生效。</p>}
    </>
  )
}

// Render the full registered provider set as a list, independent of connection count.
type Provider = Service | 'custom'
const registry: Provider[] = [...(Object.keys(providers) as Service[]), 'custom']
function nameOf(id: Provider, services: Connection[]) {
  return id === 'custom' ? '自定义模型 API' : serviceName(id, services)
}
const hosts: Partial<Record<Service, string>> = {
  openai: 'api.openai.com',
  deepseek: 'api.deepseek.com',
  glm: 'open.bigmodel.cn',
  kimi: 'api.moonshot.cn',
  qwen: 'dashscope.aliyuncs.com · 北京',
}
const payg = (id?: Provider) => id === 'glm' || id === 'kimi' || id === 'qwen'
function hint(id: Provider, services: Connection[]) {
  if (id === 'custom') return '添加兼容 Responses 的 HTTPS 服务'
  return id === 'codex'
    ? '通过 ChatGPT 账号登录'
    : hosts[id] || services.find((s) => s.provider === id)?.baseUrl || 'API 密钥'
}

function AddProvider({
  services,
  add,
  back,
}: {
  services: Connection[]
  add: (id: Provider) => void
  back: () => void
}) {
  const [term, search] = useState('')
  const all = [...new Set([...registry, ...services.map((item) => item.provider)])]
  const available = all.filter((id) =>
    (nameOf(id, services) + ' ' + hint(id, services) + ' ' + id)
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  )
  return (
    <>
      <div className="add-title">
        <button className="icon" aria-label="返回模型" onClick={back}>
          <ArrowLeft />
        </button>
        <h3>添加供应商</h3>
      </div>
      <div className="service-search">
        <MagnifyingGlass />
        <input
          type="search"
          aria-label="搜索供应商"
          autoFocus
          autoComplete="off"
          placeholder="搜索供应商"
          value={term}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div className="provider-choices">
        {available.map((id) => (
          <button key={id} aria-label={nameOf(id, services)} onClick={() => add(id)}>
            <ProviderMark id={id} />
            <span>
              {nameOf(id, services)}
              <small>{hint(id, services)}</small>
            </span>
            {services.some((service) => service.provider === id) && <small>已添加</small>}
            <CaretRight />
          </button>
        ))}
        {!available.length && <p>没有匹配的供应商。</p>}
      </div>
    </>
  )
}

function Catalog({
  entry,
  busy,
  refresh,
}: {
  entry: Connection
  busy: boolean
  refresh: () => void
}) {
  const [open, expand] = useState(false)
  const source = entry.source
  const candidate = source === 'bundled' || payg(entry.provider)
  const label = candidate
    ? '内置候选，未核实账号权限'
    : source === 'native'
      ? '运行时缓存'
      : source === 'cache'
        ? '账号目录缓存'
        : entry.provider === 'codex'
          ? 'ChatGPT 默认'
          : '供应商目录'
  return (
    <div className="service-catalog">
      <div className="setting-row">
        <button className="catalog-toggle" aria-expanded={open} onClick={() => expand(!open)}>
          {candidate ? '候选模型' : '模型'} · {entry.models.length}
          {open ? <CaretDown /> : <CaretRight />}
        </button>
        {!payg(entry.provider) && (
          <button className="text" disabled={busy} onClick={refresh}>
            <ArrowClockwise />
            刷新模型
          </button>
        )}
      </div>
      {open && (
        <>
          <p className="catalog-source">{label}</p>
          <ul>
            {entry.models.map((model) => (
              <li key={model.id}>
                <span>{model.id || model.name}</span>
                {model.id && model.name !== model.id && <small>{model.name}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

type Credential = { key: string; name?: string; baseUrl?: string }
function ApiEditor({
  id,
  current,
  storage,
  busy,
  saving,
  save,
  remove,
  cancel,
  error,
}: {
  id: Provider
  current?: Connection
  storage: string
  busy: boolean
  saving: boolean
  save: (credential: Credential) => void
  remove: () => void
  cancel: () => void
  error: (text: string) => void
}) {
  const [dirty, setDirty] = useState(false)
  const registered = !!current
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const form = e.currentTarget
        const field = form.elements.namedItem('secret') as HTMLInputElement
        const secret = field.value.trim()
        if (!secret || busy) return
        const label = (
          form.elements.namedItem('serviceName') as HTMLInputElement | null
        )?.value.trim()
        const address = (
          form.elements.namedItem('address') as HTMLInputElement | null
        )?.value.trim()
        field.value = ''
        setDirty(false)
        if (id === 'custom') {
          let url: URL | undefined
          try {
            url = new URL(address || '')
          } catch {}
          if (
            !label ||
            !url ||
            url.protocol !== 'https:' ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
          ) {
            error('请填写服务名称和 HTTPS 根地址，不要在地址中加入账号、密钥或参数。')
            return
          }
          save({ key: secret, name: label, baseUrl: address })
        } else save({ key: secret })
      }}
    >
      {id === 'custom' ? (
        <>
          <label>
            服务名称
            <input
              name="serviceName"
              required
              disabled={busy}
              autoComplete="off"
              placeholder="为此连接命名"
            />
          </label>
          <label>
            API 根地址
            <input
              name="address"
              type="url"
              required
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              placeholder="https://api.example.com/v1"
            />
          </label>
          <p>只添加支持 /models 和 /responses 的可信服务。密钥和消息将发送到此地址。</p>
        </>
      ) : (
        current?.baseUrl && (
          <p className="service-endpoint">
            API 根地址 <code>{current.baseUrl}</code>
          </p>
        )
      )}
      <label>
        {registered ? '更换 API 密钥' : 'API 密钥'}
        <input
          type="password"
          name="secret"
          autoComplete="off"
          spellCheck={false}
          required
          disabled={busy}
          placeholder={
            registered ? '••••••••　留空保留当前密钥' : '粘贴 ' + nameOf(id, []) + ' 密钥'
          }
          onChange={(e) => setDirty(!!e.target.value.trim())}
        />
      </label>
      {payg(id) && <p>{id === 'qwen' ? '使用北京地域密钥。' : ''}首次发送时验证访问权限。</p>}
      {storage && (!registered || dirty) && <p>{storage}</p>}
      <div className="setting-row service-buttons">
        {registered ? (
          <button type="button" className="text unlink" disabled={busy} onClick={remove}>
            移除密钥
          </button>
        ) : (
          <button type="button" className="outline" disabled={busy} onClick={cancel}>
            取消
          </button>
        )}
        <button type="submit" className="primary" disabled={!dirty || busy}>
          {saving ? '正在保存…' : registered ? '更换并使用' : '保存并使用'}
        </button>
      </div>
    </form>
  )
}

type Props = {
  permissions: React.ReactNode
  services: Connection[]
  preferred?: Service
  storage: string
  changed: (
    list: Connection[],
    service: Service,
    intent: 'connect' | 'refresh' | 'disconnect',
    storage?: string,
  ) => void
  close: () => void
}

export default function ModelPanel({
  services,
  preferred,
  storage,
  changed,
  close,
  permissions,
}: Props) {
  const [page, show] = useState<'general' | 'models' | 'add' | 'about' | 'permissions'>('models')
  const [active, select] = useState<Provider>()
  const area = useRef<HTMLElement>(null)
  useEffect(() => {
    if (active) {
      area.current
        ?.querySelector('.service-heading[aria-expanded=true]')
        ?.scrollIntoView({ block: 'nearest' })
    }
  }, [active])
  const [auth, setAuth] = useState<Account>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [request, setRequest] = useState<AccountAction | 'refresh' | 'save' | 'remove' | null>(null)
  const accountRequest = useRef<AbortController | null>(null)
  const pending = !!auth?.pending && !auth.loggedIn
  const busy = !!request && request !== 'status'
  const current = services.find((s) => s.provider === active)
  const checking = active === 'codex' && page === 'models'
  const cards: Provider[] = services.map((s) => s.provider)
  if (active && !cards.includes(active)) cards.unshift(active)

  function reset() {
    setError('')
    setNotice('')
  }
  function open(id?: Provider) {
    if (request === 'status') setRequest(null)
    reset()
    select(id)
    show('models')
  }
  function changePage(next: typeof page) {
    if (page === next) return
    if (request === 'status') setRequest(null)
    reset()
    select(undefined)
    show(next)
  }
  function showError(e: unknown) {
    setError(
      e instanceof Error && e.constructor === Error
        ? e.message
        : '连接失败，请检查本机服务后重试。',
    )
  }
  async function manage(action: 'save' | 'refresh' | 'remove', credential?: Credential) {
    if (!active || request) return
    setRequest(action)
    setNotice('')
    setError('')
    try {
      const result = await connections({ action, provider: active, ...credential })
      const target = active === 'custom' ? result.created : active
      if (!target) throw Error('服务未创建，请重试。')
      const entry = result.connections.find((s) => s.provider === target)
      if (active === 'custom') select(target)
      changed(
        result.connections,
        target,
        action === 'save' ? 'connect' : action === 'remove' ? 'disconnect' : 'refresh',
        result.storage,
      )
      if (action === 'remove') open()
      else if (entry?.error) setError(entry.error)
      else if (!entry?.models.length) setError('没有发现模型，请检查服务权限。')
      else
        setNotice(
          payg(active) ? '密钥已保存在本机。' : action === 'save' ? '已连接。' : '模型列表已更新。',
        )
    } catch (e) {
      showError(e)
    } finally {
      setRequest(null)
    }
  }
  async function authenticate(action: AccountAction) {
    accountRequest.current?.abort()
    const ctrl = new AbortController()
    accountRequest.current = ctrl
    setRequest(action)
    reset()
    try {
      const result = await account(action, ctrl.signal)
      if (ctrl.signal.aborted) return
      setAuth((previous) =>
        result.pending && !result.loggedIn
          ? {
              ...result,
              authUrl: result.authUrl || previous?.authUrl,
              userCode: result.userCode || previous?.userCode,
            }
          : result,
      )
      const connected = result.loggedIn && (pending || action === 'login' || !current)
      const removed = !result.loggedIn && !result.pending && (action === 'logout' || !!current)
      if (connected || removed) {
        setRequest(connected ? 'login' : 'logout')
        const response = await connections({ action: 'list' })
        if (!ctrl.signal.aborted) {
          changed(
            response.connections,
            'codex',
            connected ? 'connect' : 'disconnect',
            response.storage,
          )
          if (removed) open()
        }
      }
    } catch (e) {
      if (!ctrl.signal.aborted) showError(e)
    } finally {
      if (!ctrl.signal.aborted) setRequest(null)
    }
  }
  useEffect(() => {
    if (checking) void authenticate('status')
    return () => {
      accountRequest.current?.abort()
    }
  }, [checking])
  useEffect(() => {
    if (!checking || !pending || request || error) return
    const timer = window.setTimeout(() => void authenticate('status'), 2500)
    return () => clearTimeout(timer)
  }, [checking, pending, request, error])

  const accountForm = (
    <>
      <div className="setting-row">
        <p>通过 OpenAI 授权，在 SPS 中单独登录。</p>
        {auth?.loggedIn ? (
          <button
            className="text unlink"
            disabled={!!request}
            onClick={() => void authenticate('logout')}
          >
            退出登录
          </button>
        ) : pending ? (
          <button className="text" onClick={() => void authenticate('cancel')}>
            取消登录
          </button>
        ) : (
          <button
            className="primary"
            disabled={!!request}
            onClick={() => void authenticate('login')}
          >
            {request === 'login' ? '正在发起登录…' : request ? '正在检查…' : '使用 ChatGPT 登录'}
          </button>
        )}
      </div>
      {pending && (
        <div className="login-steps">
          {auth?.authUrl && (
            <a href={auth.authUrl} target="_blank" rel="noopener noreferrer">
              打开 OpenAI 授权页 <ArrowSquareOut />
            </a>
          )}
          {auth?.userCode && (
            <p>
              一次性代码 <code>{auth.userCode}</code>，请勿分享。
            </p>
          )}
          <p>完成授权后回到这里，登录状态会自动更新。</p>
        </div>
      )}
    </>
  )
  return (
    <Dialog title="设置" close={close} locked={busy}>
      <div className="sps-settings">
        <nav aria-label="设置分类">
          <button
            disabled={busy}
            aria-pressed={page === 'general'}
            onClick={() => changePage('general')}
          >
            <GearSix />
            通用设置
          </button>
          <button
            disabled={busy}
            aria-pressed={page === 'models' || page === 'add'}
            onClick={() => changePage('models')}
          >
            <Database />
            模型
          </button>
          <button
            disabled={busy}
            aria-pressed={page === 'permissions'}
            onClick={() => changePage('permissions')}
          >
            <ShieldCheck />
            权限
          </button>
          <button
            disabled={busy}
            aria-pressed={page === 'about'}
            onClick={() => changePage('about')}
          >
            <Info />
            关于
          </button>
        </nav>
        <section className="settings-content" ref={area} key={page}>
          {page === 'general' ? (
            <Appearance />
          ) : page === 'permissions' ? (
            permissions
          ) : page === 'about' ? (
            <>
              <h3>关于</h3>
              <div className="about-app">
                <img src="/sps.svg" width="44" height="44" alt="" />
                <div>
                  <b>Specelys</b>
                  <p>版本 {manifest.version}</p>
                </div>
              </div>
            </>
          ) : page === 'add' ? (
            <AddProvider services={services} add={open} back={() => changePage('models')} />
          ) : (
            <>
              <div className="setting-row model-heading">
                <h3>模型</h3>
                <button className="add-service" disabled={busy} onClick={() => changePage('add')}>
                  <Plus />
                  添加供应商
                </button>
              </div>
              {!cards.length && <p>还没有连接模型。</p>}
              <div className="service-stack">
                {cards.map((id) => {
                  const entry = services.find((s) => s.provider === id)
                  const expanded = active === id
                  const label =
                    id === 'codex' && pending
                      ? '等待授权'
                      : entry?.error
                        ? '需检查'
                        : entry && preferred === id
                          ? '使用中'
                          : ''
                  return (
                    <section key={id} data-service={id} data-connected={!!entry}>
                      <button
                        className="service-heading"
                        aria-label={nameOf(id, services)}
                        aria-expanded={expanded}
                        disabled={busy}
                        onClick={() => open(expanded ? undefined : id)}
                      >
                        <ProviderMark id={id} />
                        <b>{nameOf(id, services)}</b>
                        {label && (
                          <small className={entry?.error ? 'issue' : 'service-state'}>
                            {label}
                          </small>
                        )}
                        {entry && <small>{entry.models.length} 个模型</small>}
                        {expanded ? <CaretDown /> : <CaretRight />}
                      </button>
                      {expanded && (
                        <div className="service-fields">
                          {id === 'codex' ? (
                            accountForm
                          ) : (
                            <ApiEditor
                              id={id}
                              current={current}
                              storage={storage}
                              busy={busy}
                              saving={request === 'save'}
                              save={(credential) => void manage('save', credential)}
                              remove={() => void manage('remove')}
                              cancel={() => open()}
                              error={setError}
                            />
                          )}
                          {(error || current?.error) && (
                            <div role="alert">
                              {error || current?.error}
                              {id === 'codex' && (
                                <button
                                  className="text"
                                  disabled={!!request}
                                  onClick={() => void authenticate('status')}
                                >
                                  重新检查
                                </button>
                              )}
                            </div>
                          )}
                          {(request === 'refresh' || notice) && (
                            <p role="status">{request === 'refresh' ? '正在刷新模型…' : notice}</p>
                          )}
                          {current && (
                            <Catalog
                              entry={current}
                              busy={!!request}
                              refresh={() => void manage('refresh')}
                            />
                          )}
                        </div>
                      )}
                    </section>
                  )
                })}
              </div>
            </>
          )}
        </section>
      </div>
    </Dialog>
  )
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  GearSix,
  MagnifyingGlass,
  X,
} from '@phosphor-icons/react'
import { effortLevels, selected, serviceName, type Connection, type Choice } from './library'
import { ProviderMark } from './ProviderMark'
import type { Service } from './session'
import './picker.css'

export function ModelPicker({
  services,
  choice,
  disabled,
  choose,
  tune,
  refreshing,
  settings,
}: {
  services: Connection[]
  choice?: Choice
  disabled: boolean
  choose: (value: Choice) => void
  tune: (level?: string) => void
  refreshing: boolean
  settings?: () => void
}) {
  const current = selected(services, choice)
  const display = current ? (current.id ? current.name || current.id : '默认模型') : '选择模型'
  const [menu, show] = useState(false)
  const [provider, browse] = useState<Service>()
  const available = services.filter((s) => s.models.length)
  const service = available.find((s) => s.provider === provider)
  const lastProvider = useRef<Service | undefined>(undefined)
  const [filter, search] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const levels = effortLevels.filter((level) => current?.efforts.includes(level))
  const preference = choice?.effort ?? current?.defaultEffort
  const setting = preference && levels.includes(preference) ? preference : undefined
  const term = filter.trim().toLowerCase()
  const matches =
    service?.models.filter((model) => (model.name + ' ' + model.id).toLowerCase().includes(term)) ??
    []
  function enter(id?: Service) {
    search('')
    if (id) lastProvider.current = id
    browse(id)
  }
  function close() {
    show(false)
    root.current?.querySelector<HTMLButtonElement>('.model-picker')?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (disabled) show(false)
  }, [disabled])
  useLayoutEffect(() => {
    if (!menu || !popup.current) return
    const panel = popup.current
    const trigger = root.current!.querySelector<HTMLButtonElement>('[aria-expanded="true"]')!
    function place() {
      const rect = trigger.getBoundingClientRect()
      const above = rect.top >= innerHeight - rect.bottom
      const space = Math.max(rect.top, innerHeight - rect.bottom)
      const floating = space < 290
      const margin = 10
      panel.style.right =
        Math.max(
          margin,
          Math.min(innerWidth - panel.offsetWidth - margin, innerWidth - rect.right),
        ) + 'px'
      panel.style.maxHeight =
        Math.min(520, Math.max(100, (floating ? innerHeight : space) - 2 * margin)) + 'px'
      panel.style.bottom = floating
        ? margin + 'px'
        : above
          ? innerHeight - rect.top + 6 + 'px'
          : 'auto'
      panel.style.top = floating || above ? 'auto' : rect.bottom + 6 + 'px'
    }
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) show(false)
    }
    function esc(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      if (service) enter()
      else close()
    }
    place()
    const rows = Array.from(panel.querySelectorAll<HTMLButtonElement>('.provider-option'))
    const initial = service
      ? panel.querySelector<HTMLInputElement>('.model-search input')
      : (rows.find((row) => row.dataset.provider === lastProvider.current) ?? rows[0])
    initial?.focus({ preventScroll: true })
    const active = service
      ? panel.querySelector<HTMLElement>('.model-option[aria-pressed=true]')
      : initial
    active?.scrollIntoView({ block: 'nearest' })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [menu, service?.provider])

  if (!available.length)
    return (
      <button className="provider" disabled={disabled || !settings} onClick={settings}>
        <GearSix /> 连接模型 <CaretDown />
      </button>
    )
  return (
    <div ref={root} className="picker">
      <button
        className="model-picker"
        aria-label="选择模型"
        aria-haspopup="dialog"
        aria-expanded={menu}
        data-model={current?.id}
        data-provider={choice?.provider}
        title={current ? [display, setting].filter(Boolean).join(' · ') : '选择模型'}
        disabled={disabled}
        onClick={() => {
          lastProvider.current = choice?.provider
          enter()
          show(!menu)
        }}
      >
        <span className="model-text">{display}</span>
        {setting && <span className="reason-value">{setting}</span>}
        <CaretDown />
      </button>
      {menu && (
        <div className="picker-popup" ref={popup} role="dialog" aria-label="选择模型">
          <div className="picker-head">
            {service && (
              <button className="icon" aria-label="返回供应商" onClick={() => enter()}>
                <CaretLeft />
              </button>
            )}
            <b>{service ? serviceName(service.provider, services) : '模型供应商'}</b>
            {service?.provider === 'codex' && (
              <small role="status">
                {service.source === 'bundled'
                  ? '内置候选 · 以账号权限为准'
                  : refreshing
                    ? '正在更新'
                    : service.error
                      ? '本机缓存'
                      : ''}
              </small>
            )}
            <button className="icon" aria-label="关闭模型菜单" onClick={close}>
              <X />
            </button>
          </div>
          {service && (
            <label className="model-search">
              <MagnifyingGlass />
              <input
                type="search"
                aria-label="搜索模型"
                placeholder="搜索模型"
                autoComplete="off"
                value={filter}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault()
                    const el = popup.current?.querySelector<HTMLButtonElement>('.model-option')
                    if (e.key === 'Enter') el?.click()
                    else el?.focus()
                  }
                }}
              />
            </label>
          )}
          <div
            key={service?.provider ?? 'providers'}
            className="model-groups"
            role="group"
            aria-label={service ? serviceName(service.provider, services) : '模型供应商'}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowLeft' && service) return enter()
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
              e.preventDefault()
              const list = Array.from(e.currentTarget.querySelectorAll('button'))
              const n =
                list.indexOf(document.activeElement as HTMLButtonElement) +
                (e.key === 'ArrowUp' ? -1 : 1)
              if (n < 0) popup.current?.querySelector('input')?.focus()
              else list[n]?.focus()
            }}
          >
            {!service
              ? available.map((item) => {
                  const name = serviceName(item.provider, services)
                  const active = current && choice?.provider === item.provider
                  return (
                    <button
                      className="provider-option"
                      key={item.provider}
                      data-provider={item.provider}
                      aria-label={name}
                      aria-current={active ? 'true' : undefined}
                      onClick={() => enter(item.provider)}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowRight') enter(item.provider)
                      }}
                    >
                      <ProviderMark id={item.provider} />
                      <span>{name}</span>
                      {active && <Check weight="bold" />}
                      <CaretRight />
                    </button>
                  )
                })
              : matches.map((m) => {
                  const active = choice?.provider === service.provider && choice.model === m.id
                  return (
                    <button
                      className="model-option"
                      key={m.id}
                      data-model={m.id}
                      aria-pressed={active}
                      title={m.id || m.name}
                      onClick={() => {
                        choose({ provider: service.provider, model: m.id })
                        enter()
                      }}
                    >
                      <span>
                        {m.name || m.id || '默认模型'}
                        {m.name && m.id && m.name.toLowerCase() !== m.id.toLowerCase() && (
                          <small>{m.id}</small>
                        )}
                      </span>
                      {active && <Check weight="bold" />}
                    </button>
                  )
                })}
            {service && !matches.length && <p className="no-models">未找到匹配的模型</p>}
          </div>
          {!service && levels.length > 0 && (
            <div className="reasoning">
              <div className="effort-head">
                <span>推理强度</span>
                {!setting && <b>跟随模型</b>}
                <button disabled={!choice?.effort} onClick={() => tune()}>
                  恢复默认
                </button>
              </div>
              {/* Without an advertised default, the first explicit choice
                  activates the thumb. Never guess an initial level. */}
              {setting && levels.length > 1 && (
                <input
                  type="range"
                  aria-label="推理强度"
                  aria-valuetext={setting}
                  min={0}
                  max={levels.length - 1}
                  step={1}
                  value={levels.indexOf(setting)}
                  onChange={(e) => tune(levels[e.currentTarget.valueAsNumber])}
                />
              )}
              <div className="effort-steps">
                {levels.map((level) => (
                  <button key={level} aria-pressed={setting === level} onClick={() => tune(level)}>
                    {level}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!service && (
            <button
              className="picker-settings"
              disabled={!settings}
              onClick={() => {
                show(false)
                settings?.()
              }}
            >
              <GearSix /> 管理供应商
            </button>
          )}
        </div>
      )}
    </div>
  )
}

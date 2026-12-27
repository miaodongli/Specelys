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
  settings: () => void
}) {
  const current = selected(services, choice)
  const display = current ? (current.id ? current.name || current.id : '默认模型') : '选择模型'
  const [menu, show] = useState(false)
  const [browsing, browse] = useState(false)
  const [filter, search] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const levels = effortLevels.filter((level) => current?.efforts.includes(level))
  const preference = choice?.effort ?? current?.defaultEffort
  const setting = preference && levels.includes(preference) ? preference : undefined
  const hasEffort = levels.length > 0
  const term = filter.trim().toLowerCase()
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
      if (event.key === 'Escape') {
        if (browsing && current) {
          browse(false)
          return
        }
        show(false)
        trigger.focus()
      }
    }
    place()
    panel
      .querySelector<HTMLElement>(browsing ? '.model-search input' : '.picker-switch')
      ?.focus({ preventScroll: true })
    panel.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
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
  }, [menu, browsing, current?.id])

  if (!services.some((s) => s.models.length))
    return (
      <button className="provider" disabled={disabled} onClick={settings}>
        <GearSix /> 连接模型 <CaretDown />
      </button>
    )
  const matches =
    !menu || !browsing
      ? []
      : services
          .map((service) => {
            const name = serviceName(service.provider, services)
            const models = service.models.filter((m) =>
              (name + ' ' + m.name + ' ' + m.id).toLowerCase().includes(term),
            )
            return { service, name, models }
          })
          .filter((row) => row.models.length > 0)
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
          search('')
          browse(!current)
          show(!menu)
        }}
      >
        <span className="model-text">{display}</span>
        {setting && <span className="reason-value">{setting}</span>}
        <CaretDown />
      </button>
      {menu && (
        <div
          className={'picker-popup' + (browsing ? ' browsing' : '')}
          ref={popup}
          role="dialog"
          aria-label="选择模型"
        >
          {browsing ? (
            <>
              <div className="picker-head">
                {current && (
                  <button className="icon" aria-label="返回推理强度" onClick={() => browse(false)}>
                    <CaretLeft />
                  </button>
                )}
                <label className="model-search">
                  <MagnifyingGlass />
                  <input
                    type="search"
                    aria-label="搜索模型"
                    placeholder="搜索模型或提供商"
                    value={filter}
                    onChange={(e) => search(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'ArrowDown' ||
                        (e.key === 'Enter' && !e.nativeEvent.isComposing)
                      ) {
                        e.preventDefault()
                        const el = popup.current?.querySelector<HTMLButtonElement>('.model-option')
                        if (e.key === 'Enter') el?.click()
                        else el?.focus()
                      }
                    }}
                  />
                </label>
                <button className="icon" aria-label="关闭模型菜单" onClick={() => show(false)}>
                  <X />
                </button>
              </div>
              <div
                className="model-groups"
                onKeyDown={(e) => {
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
                {matches.map(({ service, name, models }) => (
                  <div key={service.provider} role="group" aria-label={name}>
                    <div className="group-label">
                      {name}
                      {service.provider === 'codex' && (
                        <small>
                          {service.source === 'bundled'
                            ? '内置候选 · 以账号权限为准'
                            : refreshing
                              ? '正在更新'
                              : service.error
                                ? '本机缓存'
                                : ''}
                        </small>
                      )}
                    </div>
                    {models.map((m) => {
                      const active = choice?.provider === service.provider && choice.model === m.id
                      return (
                        <button
                          className="model-option"
                          key={m.id}
                          data-model={m.id}
                          aria-pressed={active}
                          title={m.id || m.name}
                          onClick={() => {
                            search('')
                            choose({ provider: service.provider, model: m.id })
                            browse(false)
                          }}
                        >
                          <span>
                            {m.name || m.id}
                            {m.name && m.id && m.name.toLowerCase() !== m.id.toLowerCase() && (
                              <small>{m.id}</small>
                            )}
                          </span>
                          {active && <Check weight="bold" />}
                        </button>
                      )
                    })}
                  </div>
                ))}
                {!matches.length && <p className="group-label">未找到匹配的模型</p>}
              </div>
            </>
          ) : (
            <>
              <button
                className="picker-switch"
                aria-label="切换模型"
                onClick={() => {
                  search('')
                  browse(true)
                }}
              >
                <span>{display}</span>
                <small>切换模型</small>
                <CaretRight />
              </button>
              {hasEffort && (
                <div className="reasoning">
                  <div className="effort-head">
                    <span>推理强度</span>
                    <b>{setting || '跟随模型'}</b>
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
                      <button
                        key={level}
                        aria-pressed={setting === level}
                        onClick={() => tune(level)}
                      >
                        {level}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {current && !hasEffort && <p className="reason-note">此模型使用服务默认推理设置。</p>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

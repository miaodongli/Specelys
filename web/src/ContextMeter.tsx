import { useEffect, useEffectEvent, useId, useReducer, useState } from 'react'
import { contextView, type WindowCount } from './context'
import { readWindowCount, type Conversation } from './library'
import type { Control } from './session'
import type { Turn } from './turn'
import './context.css'

const emptyWindow: WindowCount = { used: 0, capacity: 256000 }
type Reading = { count?: WindowCount; problem?: string }

// The app owns the reader, independently of where (or whether) the composer
// is mounted. Changing the receiver rechecks access, never the window identity.
export function useWindowCount(
  chat: Conversation,
  turn: Turn,
  revision: number,
  state: Control,
): Reading {
  const [, refresh] = useReducer((n) => n + 1, 0)
  const { id, projectId, provider, model, messages } = chat
  const { windowMeter: cache, request } = turn
  const empty = !messages.length || !!(request && cache.firstRequest)
  // A live operation can produce many events. Read the last committed window
  // once on entry/reconnection and again on completion, not on every tool call.
  const changes = request ? null : messages.length
  const plugins = state.plugins.map(({ id, document, version }) => ({ id, document, version }))
  const versions = request ? null : JSON.stringify(plugins)
  const board = useEffectEvent(() => plugins)
  useEffect(() => {
    if (empty) {
      cache.reading = { project: projectId, count: emptyWindow }
      return
    }
    if (!provider) return
    const ctrl = new AbortController()
    function publish(reading: Reading) {
      if (ctrl.signal.aborted || turn.windowMeter !== cache) return
      cache.reading = { project: projectId, ...reading }
      refresh()
    }
    const timer = setTimeout(async () => {
      try {
        const { used, capacity, last } = await readWindowCount(
          { id, provider, model },
          board(),
          ctrl.signal,
        )
        if (
          typeof used === 'number' &&
          Number.isSafeInteger(used) &&
          used >= 0 &&
          capacity === emptyWindow.capacity
        ) {
          publish({ count: { used, capacity, last: request ? undefined : last } })
        } else {
          publish({ problem: '当前连接没有可核验的历史' })
        }
      } catch {
        publish({ problem: '暂时无法读取本机记录' })
      }
    }, 60)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [turn, cache, id, projectId, provider, model, empty, request, changes, revision, versions])

  if (empty) return { count: emptyWindow }
  if (!provider) return { problem: '请先选择模型连接' }
  const reading = cache.reading
  if (reading?.project === projectId) return reading
  return { problem: '正在核对本机记录' }
}

export function ContextMeter({ reading, busy }: { reading: Reading; busy: boolean }) {
  const { count, problem } = reading
  const view = count && contextView(count.used, count.capacity)
  const last = !busy && count?.last
  const label = view?.label ?? '待核算'
  const tip = useId()
  const [open, show] = useState(false)
  useEffect(() => {
    if (!open) return
    function dismiss(e: KeyboardEvent) {
      if (e.key === 'Escape') show(false)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [open])

  return (
    <>
      <div
        className="window-meter"
        data-tone={view?.tone}
        data-risk={view?.danger || undefined}
        onPointerEnter={() => show(true)}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch' && !e.currentTarget.matches(':has(:focus-visible)'))
            show(false)
        }}
        onFocus={() => show(true)}
        onBlur={() => show(false)}
      >
        <div
          className="window-gauge"
          role="progressbar"
          tabIndex={0}
          aria-label="窗口有效上下文"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={view?.width}
          aria-valuetext={label}
          aria-describedby={tip}
        >
          <span>上下文</span>
          <span className="window-track">
            <i style={{ width: (view?.width ?? 0) + '%' }} />
          </span>
          <span>{label}</span>
        </div>
        <div id={tip} role="tooltip" hidden={!open} className="window-tip">
          <span>上下文窗口</span>
          {view ? (
            <>
              <strong>
                {view.label} 已用（剩余 {view.remaining}）
              </strong>
              <span>{view.amount}</span>
            </>
          ) : (
            <span>{problem}</span>
          )}
        </div>
      </div>
      {last && last.state !== 'complete' && (
        <div className="window-status" role="status">
          上一轮未完成，请先核对现场。插件操作成功 {last.completed} 次，失败 {last.failed}{' '}
          次，待核验 {last.pending} 次。没有自动重试。
        </div>
      )}
    </>
  )
}

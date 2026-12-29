import { useState, useEffect, type RefObject } from 'react'

const key = 'sps.agent-width'
function bound(value: number) {
  return Math.min(Math.max(340, value), Math.max(340, window.innerWidth - 540))
}
function initial() {
  try {
    return Number(localStorage.getItem(key)) || 0
  } catch {
    return 0
  }
}
export function PaneDivider({
  pane,
  restored,
  changed,
}: {
  pane: RefObject<HTMLElement | null>
  restored?: number
  changed?: (value: number) => void
}) {
  const [width, setSize] = useState(() => restored ?? initial())
  useEffect(() => {
    const panel = pane.current!
    function update() {
      if (width) panel.style.setProperty('--side', bound(width) + 'px')
      else panel.style.removeProperty('--side')
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [width, pane])
  function save(value: number) {
    setSize(value)
    if (changed) return changed(value)
    try {
      localStorage.setItem(key, String(value))
    } catch {
      /* session only */
    }
  }
  return (
    <div
      role="separator"
      aria-label="调整 Agent 宽度"
      aria-orientation="vertical"
      tabIndex={0}
      title="拖动调整 Agent 宽度，双击还原"
      className="pane-divider"
      onDoubleClick={() => save(0)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) setSize(bound(innerWidth - e.clientX))
      }}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId)
        save(width)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Home') save(0)
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          save(bound((pane.current?.offsetWidth || 0) + (e.key === 'ArrowLeft' ? 36 : -36)))
        }
      }}
    />
  )
}

import { useState } from 'react'
import { artwork } from './brand/marks'
import type { Plugin } from './plugins'

// Only static, host-owned vectors render inline. A plugin may contribute an
// optional size-limited PNG, never an executable SVG, HTML string or URL.
export function PluginIcon({ plugin, compact = false }: { plugin: Plugin; compact?: boolean }) {
  const [failed, fail] = useState('')
  const { id, generation } = plugin
  const classes = 'plugin-icon' + (compact ? ' outline-mark' : '')
  if (plugin.artwork && generation && failed !== generation)
    return (
      <img
        className={classes}
        src={'/icons/' + encodeURIComponent(id) + '/' + encodeURIComponent(generation)}
        width={48}
        height={48}
        alt=""
        onError={() => fail(generation)}
      />
    )
  return (
    <svg
      className={classes}
      viewBox="0 0 48 48"
      width={48}
      height={48}
      fill="none"
      aria-hidden="true"
    >
      {!compact && (
        <rect
          x=".6"
          y=".6"
          width="46.8"
          height="46.8"
          rx="10.5"
          fill="var(--surface)"
          stroke="var(--strong-line)"
        />
      )}
      <g
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={compact ? 2.6 : 1.7}
        transform={compact ? undefined : 'translate(3 3) scale(.875)'}
      >
        {artwork.get(id) ?? (
          <>
            <path d="M7 15 24 6 41 15 24 24Z M7 24 24 33 41 24" stroke="var(--blue)" />
            <path d="M7 33 24 42 41 33M24 24V33" stroke="var(--steel)" />
          </>
        )}
      </g>
    </svg>
  )
}

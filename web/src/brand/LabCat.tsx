import { useEffect, useId, useState } from 'react'

export type CatState = 'idle' | 'thinking' | 'running' | 'waiting_approval' | 'error' | 'completed'
const key = 'sps.cat'
export function catStyle() {
  try {
    const v = localStorage.getItem(key)
    if (v === 'off' || v === 'still') return v
  } catch {}
  return 'on'
}
export function CatSetting() {
  const [value, set] = useState(catStyle)
  return (
    <div className="setting-row">
      <label htmlFor="cat-style">实验室橘猫</label>
      <select
        id="cat-style"
        value={value}
        onChange={(e) => {
          try {
            localStorage.setItem(key, e.target.value)
          } catch {}
          set(catStyle())
          window.dispatchEvent(new Event('sps-cat'))
        }}
      >
        <option value="on">跟随任务</option>
        <option value="still">静态</option>
        <option value="off">关闭</option>
      </select>
    </div>
  )
}
export function LabCat({ state }: { state: CatState }) {
  const [style, setStyle] = useState(catStyle)
  const [hidden, pause] = useState(document.hidden)
  const prefix = useId()
  const [settled, rest] = useState(false)
  useEffect(() => {
    rest(false)
    // Settle only the completion gesture. All work states come from the live turn.
    if (state !== 'completed') return
    const end = window.setTimeout(() => rest(true), 1050)
    return () => window.clearTimeout(end)
  }, [state])
  useEffect(() => {
    const sync = () => setStyle(catStyle())
    const toggle = () => pause(document.hidden)
    window.addEventListener('storage', sync)
    window.addEventListener('sps-cat', sync)
    document.addEventListener('visibilitychange', toggle)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener('sps-cat', sync)
      document.removeEventListener('visibilitychange', toggle)
    }
  }, [])
  if (style === 'off') return null
  const fur = 'url(#' + prefix + '-fur)'
  const glass = 'url(#' + prefix + '-glass)'
  const warm = '#ffb451',
    cream = '#fff4df',
    stripe = '#e98027',
    ink = '#824620'
  const awake = ['running', 'thinking', 'error', 'waiting_approval'].includes(state)
  return (
    <svg
      viewBox="0 0 210 158"
      aria-hidden="true"
      data-state={state === 'completed' && settled ? 'idle' : state}
      className={'lab-cat ' + (hidden || style === 'still' ? 'cat-still' : '')}
      fill="none"
      stroke={ink}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.85"
    >
      <defs>
        <linearGradient id={prefix + '-fur'} x1="0" x2=".25" y2="1">
          <stop stopColor="#ffcc7b" />
          <stop offset=".56" stopColor="#ffad46" />
          <stop offset="1" stopColor="#f29a37" />
        </linearGradient>
        <linearGradient id={prefix + '-glass'} x1="0" x2=".4" y2="1">
          <stop stopColor="#c4e0eb" />
          <stop offset=".9" stopColor="#f4fbff" stopOpacity=".8" />
        </linearGradient>
      </defs>
      <path stroke="none" fill="#392312" opacity=".12" d="M11 100Q105 94 186 99Q108 107 11 100" />
      <g className="cat-coat">
        <path fill={fur} d="M64 66C86 39 110 34 134 39C163 44 183 63 181 86Q181 99 166 100H50Z" />
        <path
          fill={stripe}
          stroke="none"
          d="M95 44Q89 58 103 66Q97 54 107 40M115 39Q108 56 125 68Q116 53 126 39M136 41Q132 58 150 66Q142 52 146 44M154 50Q154 59 167 67L164 58Z"
        />
        <path fill={warm} d="M126 85C124 68 142 61 154 69C164 75 168 83 167 97Q147 103 129 98" />
        <path
          fill={stripe}
          stroke="none"
          d="M142 67Q142 79 155 82L151 77Q149 74 149 68M132 70Q133 82 144 83Q137 74 139 68Z"
        />
        <path fill={cream} d="M117 89Q124 87 131 90Q136 92 144 92L153 98Q147 101 117 100" />
        <path strokeWidth="1.15" d="M129 99q-2-4 1-6m5 6q-1-2 0-4" />
        <path stroke="none" fill={cream} d="M72 68Q75 91 117 93L116 99H47Z" />
      </g>
      <g className="cat-tail">
        <path
          stroke="#754328"
          strokeWidth="17"
          d="M168 78C197 91 202 108 180 115S146 122 143 139"
        />
        <path stroke={warm} strokeWidth="13.6" d="M168 78C197 91 202 108 180 115S146 122 143 139" />
        <path
          stroke={stripe}
          strokeWidth="13.6"
          strokeLinecap="butt"
          strokeDasharray="7 10"
          d="M172 80C197 93 202 108 180 115S146 122 143 139"
        />
        <path stroke={cream} strokeWidth="13.4" d="M143 139q.8-5 3-7" />
        <path stroke="#ffe4ad" opacity=".7" strokeWidth="2.2" d="M171 75Q201 91 194 105" />
      </g>
      <g className="cat-left">
        <path
          fill={fur}
          d="M55 82C47 82 33 84 27 89C20 89 12 89 8 96C4 103 10 109 17 106L20 105Q26 106 29 101Q45 104 54 99"
        />
        <path
          stroke="none"
          fill={stripe}
          d="M31 88Q37 87 39 96Q40 89 37 86M43 85Q46 92 52 93L49 85Z"
        />
        <path fill={cream} d="M28 93Q26 90 20 90Q11 89 8 96C4 103 10 109 17 106Q25 107 29 100" />
        <path strokeWidth="1.2" d="M13 106q-1-4 2-8m5 7q-1-3 2-7" />
      </g>
      <g className="cat-head">
        <g className="cat-ear ear-l">
          <path fill={warm} d="M27 44C22 32 19 8 25 6Q33 3 51 25Z" />
          <path fill="#f59178" strokeWidth="1.15" d="M30 35Q25 26 27 13Q34 16 43 29" />
          <path stroke={cream} strokeWidth="2" d="m31 36-2-7 5 4-1-6" />
        </g>
        <g className="cat-ear ear-r">
          <path fill={warm} d="M70 22C82 9 95 2 99 7Q103 15 95 45Z" />
          <path fill="#f59178" strokeWidth="1.15" d="M82 26Q88 17 95 13Q96 24 90 35" />
          <path stroke={cream} strokeWidth="2" d="m90 36 2-7-5 4 1-5" />
        </g>
        <path
          fill={fur}
          d="M27 38C37 15 76 10 94 35Q100 44 101 56L106 62 101 63Q101 68 104 71L99 70C94 87 78 96 61 96C40 96 27 85 22 72L16 70 21 64 16 62 21 55Q21 45 27 38Z"
        />
        <path
          fill={stripe}
          stroke="none"
          d="M55 19 61 34 65 19M43 22 52 33 50 20M71 20 70 33 79 23M22 49Q31 50 36 57L22 54M20 62 35 64 23 68M100 50Q91 50 87 58L100 55M100 63 88 65 99 69"
        />
        <path
          fill={cream}
          stroke="none"
          d="M24 70Q33 76 39 70C50 60 52 55 60 56C69 55 73 68 82 71Q92 75 98 69C91 87 75 95 61 95C42 95 29 81 24 70Z"
        />
        <g className="cat-eyes" stroke="#4b2d1c" strokeWidth="2.45">
          {awake ? (
            <g fill="#4b2d1c" stroke="none">
              <ellipse cx="44" cy="58" rx="3.3" ry="4.7" />
              <ellipse cx="77" cy="58" rx="3.3" ry="4.7" />
              <circle cx="45" cy="56" r="1.3" fill="white" />
              <circle cx="78" cy="56" r="1.3" fill="white" />
            </g>
          ) : (
            <path d="M37 59q6-7 13 0M71 59q6-7 13 0" />
          )}
        </g>
        <path fill="#dd775b" strokeWidth="1.2" d="M56 64Q61 62 65 64Q61 72 56 64Z" />
        <path strokeWidth="1.5" d="M60.5 68v1q-4 7-9 2M61 69q4 6 9 1" />
        <path stroke="#d77737" opacity=".65" d="M56 78q5 3 10 0" />
        <path
          strokeWidth="1.1"
          opacity=".84"
          d="M40 68 11 64M39 72 9 75M39 76 16 84M83 68l27-6M84 72l28 2M82 76l24 8"
        />
        <path strokeWidth="2" stroke="#d97747" d="M45 67h.2m3 3h.2m25-3h.2m3 3h.2" />
        <g className="goggles">
          <path fill="#bbc8d3" d="m27 30-5 2-1 10 8 1M92 30l5 2 3 10-8 1" />
          <path
            fill="#fff5da"
            stroke="#72533e"
            d="M26 32C26 24 39 22 59 22S94 22 95 31C96 42 93 52 83 53C67 55 68 42 61 42C54 42 54 54 40 53C29 52 25 44 26 32Z"
          />
          <path
            fill={glass}
            stroke="#676261"
            strokeWidth="1.4"
            d="M30 33Q30 26 60 26T91 32Q91 49 81 49C68 49 71 38 61 38C51 38 53 49 41 49Q30 49 30 33Z"
          />
          <path stroke="#fff" strokeWidth="3.6" d="m47 30-11 11M50 34l-8 10M83 32l-9 10" />
          <path stroke="#bfcdd5" d="M57 28v7m7-7v7" />
        </g>
        {state === 'error' && <circle cx="106" cy="21" r="7" fill="#c94d3e" stroke="white" />}
      </g>
      <g className="cat-paw">
        <path
          fill={fur}
          d="M124 76Q106 74 91 82C84 86 80 92 75 99C62 102 62 118 72 119Q81 121 87 112C91 103 100 102 110 101L127 98"
        />
        <path
          fill={stripe}
          stroke="none"
          d="M91 83Q99 84 103 94Q103 84 97 80M104 79Q110 81 114 89Q115 82 110 77M117 77Q124 82 126 86L123 77Z"
        />
        <path fill={cream} d="M75 99C65 102 61 115 69 118Q76 122 84 116Q90 112 88 105" />
        <path strokeWidth="1.3" d="M72 119q-1-6 3-10M79 118q0-5 3-7" />
      </g>
    </svg>
  )
}

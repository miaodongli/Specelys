import { useId } from 'react'

// A visual identity for existing manifests, which don't ship artwork.
// The id is stable across catalog order, installation, project and version.
const marks = [
  <g>
    <path d="m9 30 15 8 15-8m-30-6 15 8 15-8" opacity=".62" />
    <path d="m9 18 15-8 15 8-15 8z" fill="white" fillOpacity=".22" />
  </g>,
  <g>
    <path d="M7 31Q11 31 13 26T18 26T23 25T28 21T33 26T41 19" opacity=".45" />
    <path d="M7 18H11C15 18 14 31 17 31S20 10 23 10 25 37 28 37 31 18 35 18H41" />
  </g>,
  <g>
    <path d="M7 35C15 35 17 23 23 23S31 35 41 35" opacity=".5" />
    <path d="M7 35C15 35 15 32 19 26S24 11 28 11 32 26 35 31Q37 35 41 35" />
    <path d="M7 35H41" opacity=".58" />
    <circle cx="28" cy="11" r="2.8" stroke="none" fill="white" />
  </g>,
  <g>
    <path d="M11 33 33 11M20 11H34V25" />
    <rect x="8" y="30" width="9" height="9" rx="2" fill="white" stroke="none" />
    <path d="m23 39 16-16" opacity=".55" />
  </g>,
  <g>
    <path d="m10 36 4-15 19-11 5 5-11 19-17 2Zm0 0 10-10" />
    <circle cx="22" cy="24" r="3" />
    <path d="m27 14 7 7" opacity=".6" />
  </g>,
]

const colors = [
  ['#F17B91', '#B22E60'],
  ['#9274FB', '#5035C9'],
  ['#10C5B2', '#006B81'],
  ['#529EFF', '#204CD0'],
  ['#FAAA48', '#C75223'],
]

export function PluginIcon({ id }: { id: string }) {
  const gradient = useId()
  const value =
    [...id].reduce((hash, c) => Math.imul(hash ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0
  const [start, end] = colors[(value >>> 8) % colors.length]
  return (
    <svg
      className="plugin-icon"
      viewBox="0 0 48 48"
      width="48"
      height="48"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradient} x1=".2" y1="0" x2=".8" y2="1">
          <stop stopColor={start} />
          <stop offset="1" stopColor={end} />
        </linearGradient>
      </defs>
      <rect width="48" height="48" rx="13" fill={'url(#' + gradient + ')'} />
      <rect
        x=".75"
        y=".75"
        width="46.5"
        height="46.5"
        rx="12.25"
        stroke="white"
        strokeOpacity=".18"
      />
      <g stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.8">
        {marks[value % marks.length]}
      </g>
    </svg>
  )
}

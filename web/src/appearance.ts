// Preferences belong to this browser. They never enter the project or Agent context.
const fontKey = 'sps.answer-size'
const themeKey = 'sps.theme'
export const sizes = Array.from({ length: 11 }, (_, index) => 12 + index)
export type Theme = 'light' | 'dark'
export type ThemeSetting = Theme | 'system'

const palettes = {
  light: {
    surface: '#ffffff',
    text: '#232427',
    muted: '#68696e',
    border: '#e9e9ec',
    accent: '#18191c',
    wash: '#f8f8f8',
    onAccent: '#ffffff',
  },
  dark: {
    surface: '#1b1b1d',
    text: '#ededf0',
    muted: '#acacb5',
    border: '#38383c',
    accent: '#f4f4f5',
    wash: '#151516',
    onAccent: '#18191a',
  },
}

export function makeAppearance(size: number, theme: Theme) {
  const fontSize = sizes.includes(size) ? size : 16
  const scale = (base: number, factor: number) => +(base + fontSize * factor).toFixed(2)
  return {
    version: 1 as const,
    theme,
    fontSize,
    uiSize: scale(4, 0.66),
    subSize: scale(3, 0.66),
    metaSize: scale(3, 0.6),
    codeSize: scale(2, 0.8),
    colors: palettes[theme],
  }
}

export type Appearance = ReturnType<typeof makeAppearance>
const listeners = new Set<() => void>()
let current = { mode: 'light' as ThemeSetting, appearance: makeAppearance(16, 'light') }
let media: MediaQueryList
export const readAppearance = () => current
export function subscribeAppearance(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function apply(size: number, mode: ThemeSetting, force = false) {
  const theme = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode
  const old = current.appearance
  const next = makeAppearance(size, theme)
  if (!force && old.fontSize === next.fontSize && old.theme === next.theme) {
    if (current.mode === mode) return
    current = { mode, appearance: old }
  } else {
    current = { mode, appearance: next }
    const root = document.documentElement
    const { surface, text, muted, border, accent, onAccent, wash } = next.colors
    root.dataset.theme = theme
    const values = {
      'answer-size': next.fontSize + 'px',
      'ui-size': next.uiSize + 'px',
      'sub-size': next.subSize + 'px',
      'meta-size': next.metaSize + 'px',
      'code-size': next.codeSize + 'px',
      surface,
      ink: text,
      soft: muted,
      line: border,
      accent,
      'on-accent': onAccent,
      wash,
    }
    for (const [name, value] of Object.entries(values)) root.style.setProperty('--' + name, value)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', wash)
  }
  for (const listener of listeners) listener()
}

function restore(force = false) {
  let savedTheme, savedSize
  try {
    savedTheme = localStorage.getItem(themeKey)
    savedSize = Number(localStorage.getItem(fontKey))
  } catch {
    if (force) apply(16, 'light', true)
    return
  }
  const mode = savedTheme === 'dark' || savedTheme === 'system' ? savedTheme : 'light'
  apply(savedSize, mode, force)
}

export function loadAppearance() {
  media = window.matchMedia('(prefers-color-scheme: dark)')
  media.addEventListener('change', () => {
    if (current.mode === 'system') apply(current.appearance.fontSize, 'system')
  })
  window.addEventListener('storage', (e) => {
    if (e.key === fontKey || e.key === themeKey || e.key === null) restore()
  })
  restore(true)
}

export function changeAppearance(value: number | ThemeSetting) {
  const size = current.appearance.fontSize
  if (typeof value === 'number') apply(value, current.mode)
  else apply(size, value)
  try {
    if (typeof value === 'number')
      localStorage.setItem(fontKey, String(current.appearance.fontSize))
    else localStorage.setItem(themeKey, current.mode)
    return true
  } catch {
    return false
  }
}

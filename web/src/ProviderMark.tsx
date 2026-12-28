import { Aperture, CirclesThree, Cube, Globe, Moon, UserCircle, Waves } from '@phosphor-icons/react'
import type { Service } from './session'

const symbols = {
  codex: UserCircle,
  openai: Aperture,
  deepseek: Waves,
  glm: Cube,
  kimi: Moon,
  qwen: CirclesThree,
}

export function ProviderMark({ id }: { id: Service | 'custom' }) {
  const key = Object.hasOwn(symbols, id) ? (id as keyof typeof symbols) : 'custom'
  const Mark = key === 'custom' ? Globe : symbols[key]
  return <Mark weight="duotone" className={'provider-mark ' + key} aria-hidden="true" />
}

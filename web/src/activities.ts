import type { Message } from './library'

export const shellTag = 'Shell · '
// Historical plugin warnings were saved as an error beginning with the two
// validated dispatch identifiers. Keep actual turn failures in the foreground.
export function isActivity(m?: Message) {
  return (
    m?.role === 'tool' ||
    m?.role === 'summary' ||
    (m?.role === 'error' && /^[a-z][a-z0-9_-]{0,63} · [a-z][a-z0-9_.-]{0,95} · /.test(m.text))
  )
}
export function promptIndices(messages: Message[]) {
  let last = -1
  return messages.map((m, i) => {
    if (m.role === 'boundary' || (m.role === 'error' && !isActivity(m))) last = -1
    if (m.role === 'you') last = i
    return last
  })
}

export type ContextUsage = {
  kind: 'context'
  used: number
  capacity: number
  estimated: boolean
  phase: 'pending' | 'compacting' | 'compacted' | 'failed' | 'ready' | 'cancelled'
}
export type WindowCount = {
  used: number
  capacity: number
  last?: { state: string; completed: number; failed: number; pending: number }
}

export type WindowMeterCache = {
  firstRequest?: boolean
  reading?: { project: string; count?: WindowCount; problem?: string }
}

const integer = new Intl.NumberFormat('zh-CN')
const compact = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
function tokens(n: number) {
  return n < 10000 ? integer.format(n) : compact.format(n / 1000) + 'k'
}

export function contextView(used: number, capacity: number) {
  const percent = (100 * used) / capacity
  // Both labels share a rounded value, but the track and thresholds keep full precision.
  const fine = percent < 1 || (percent > 99 && percent < 100)
  const shown = fine ? Math.round(percent * 100) / 100 : Math.round(percent)
  const tiny = used > 0 && percent < 0.01
  const full = used < capacity && percent > 99.99
  return {
    percent,
    width: Math.min(percent, 100),
    tone: percent <= 30 ? 'green' : percent <= 60 ? 'yellow' : 'red',
    danger: percent > 90,
    label: tiny ? '<0.01%' : full ? '>99.99%' : shown + '%',
    remaining: tiny
      ? '>99.99%'
      : full
        ? '<0.01%'
        : Math.max(0, Math.round((100 - shown) * 100) / 100) + '%',
    amount: '已用约 ' + tokens(used) + ' 标记，共 ' + tokens(capacity),
  }
}

export const phaseMessage: Record<ContextUsage['phase'], string> = {
  ready: '',
  pending: '上下文有点挤，多给我点空间。等待安全压缩。',
  compacting: '我在压缩上下文，稍等一下……',
  compacted: '上下文整理好了，我们继续。',
  failed: '压缩未完成，已保留本机对话。请重试。',
  cancelled: '压缩已停止，本机对话已保留。',
}

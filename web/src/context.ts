export type ContextUsage = {
  kind: 'context'
  used: number
  capacity: number
  estimated: boolean
  phase: 'pending' | 'compacting' | 'compacted' | 'failed' | 'ready' | 'cancelled'
}
export function contextView(used: number, capacity: number) {
  const percent = (100 * used) / capacity
  const danger = percent > 90
  return {
    percent,
    width: Math.min(percent, 100),
    tone: percent <= 30 ? 'green' : percent <= 60 ? 'yellow' : 'red',
    danger,
    label: (used > 0 && percent < 1 ? '<1' : Math.floor(percent)) + '%',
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

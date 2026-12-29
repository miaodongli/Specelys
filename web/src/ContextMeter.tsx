import { contextView, phaseMessage, type ContextUsage } from './context'
import './context.css'

export function ContextMeter({ value, hasHistory }: { value?: ContextUsage; hasHistory: boolean }) {
  const known = !!value || !hasHistory
  const { used = 0, capacity = 256000, estimated = false, phase = 'ready' } = value ?? {}
  const v = contextView(used, capacity)
  const number = new Intl.NumberFormat('zh-CN')
  const label = known ? (estimated ? '约 ' : '') + v.label : '待核算'
  const status = phaseMessage[phase]
  return (
    <details className="window-meter" data-tone={v.tone} data-risk={v.danger || undefined}>
      <summary aria-label={'上下文用量 ' + label}>
        <span>上下文</span>
        <span
          className="window-track"
          role="progressbar"
          aria-label="已使用上下文"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={known ? v.width : undefined}
          aria-valuetext={label}
        >
          <i style={{ width: v.width + '%' }} />
        </span>
        <span>{label}</span>
        {v.danger && <strong>空间紧张</strong>}
        {!!status && (
          <span role="status" className="window-status">
            {status}
          </span>
        )}
      </summary>
      <div>
        {value
          ? (estimated ? '估算 ' : '') +
            number.format(used) +
            ' / ' +
            number.format(capacity) +
            ' tokens'
          : hasHistory
            ? '发送时核算当前模型可接续的对话。'
            : '窗口预算 256,000 tokens，实际容量以模型可用上限为准。'}
        <span>90% 自动压缩 · 当前占用含缓存</span>
      </div>
    </details>
  )
}

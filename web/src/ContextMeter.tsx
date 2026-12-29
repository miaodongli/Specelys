import { useEffect, useState } from 'react'
import { contextView, phaseMessage, type ContextUsage } from './context'
import { request, type Conversation } from './library'
import type { Control } from './session'
import './context.css'

type WindowStats = {
  used: number
  capacity: number
  estimated: boolean
  shortened: boolean
  revision: number
  turns: number
  partial?: number
  excluded?: number
  priorSize?: number
  foldedSize?: number
  billing?: { reports: number; input: number; output: number; cached: number }
  model?: ContextUsage & { at: number; provider: string; model: string }
  rebuilt?: number
  compacted?: number
  nativeCompact?: number
  last?: { state: string; at: number; completed: number; failed: number; pending: number }
}

const number = new Intl.NumberFormat('zh-CN')
const time = (stamp?: number) =>
  stamp
    ? new Date(stamp).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '暂无'
function amount(usage: { estimated: boolean; used: number; capacity: number }) {
  return (
    (usage.estimated ? '约 ' : '') +
    number.format(usage.used) +
    ' / ' +
    number.format(usage.capacity) +
    ' tokens'
  )
}
function track(view: ReturnType<typeof contextView>, label: string, known: boolean, name: string) {
  return (
    <span
      className="window-track"
      role="progressbar"
      aria-label={name}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={known ? view.width : undefined}
      aria-valuetext={label}
    >
      <i style={{ width: view.width + '%' }} />
    </span>
  )
}
export function ContextMeter({
  value,
  chat,
  busy,
  revision,
  state,
}: {
  value?: ContextUsage
  chat: Conversation
  busy: boolean
  revision: number
  state: Control
}) {
  const [snapshot, show] = useState<{ key: string; data?: WindowStats; failed?: boolean }>()
  const { id, provider, model, messages } = chat
  const empty = !messages.length
  // Only the document/version identifiers go to the local reader.
  const board = JSON.stringify(
    state.plugins.map(({ id, document, version }) => ({ id, document, version })),
  )
  const key = JSON.stringify([id, provider, model, messages.length, revision, board])
  const current = snapshot?.key === key
  const info = !empty && (current || busy) ? snapshot?.data : undefined
  const reason = !provider
    ? '请先选择模型连接。'
    : busy
      ? '窗口计量将在本轮结束后更新。'
      : !current
        ? '正在核对本机历史和任务记录…'
        : snapshot.failed
          ? '暂时无法读取本机统计，请稍后重试。'
          : '未找到当前连接可核验的窗口记录。'
  useEffect(() => {
    if (empty || busy || !provider) return
    const ctrl = new AbortController()
    const timeout = setTimeout(() => {
      void request<WindowStats>(
        { action: 'windowStatus', id, provider, model, state: { plugins: JSON.parse(board) } },
        false,
        false,
        ctrl.signal,
      )
        .then((result) => {
          if (!ctrl.signal.aborted) show({ key, data: result.capacity ? result : undefined })
        })
        .catch(() => {
          if (!ctrl.signal.aborted) show({ key, failed: true })
        })
    }, 60)
    return () => {
      clearTimeout(timeout)
      ctrl.abort()
    }
  }, [id, provider, model, busy, empty, messages.length, revision, board, key])
  const known = !!info || empty
  const v = contextView(info?.used ?? 0, 256000)
  const label = !known
    ? '待核算'
    : v.label === '<1%'
      ? '不足 1%'
      : (info?.used && info.estimated ? '约 ' : '') + v.label
  const live = busy ? value : (info?.model ?? (!current ? value : undefined))
  const m = live ? contextView(live.used, live.capacity) : undefined
  const warning = busy && value ? phaseMessage[value.phase] : ''
  const last = info?.last
  const interrupted = !busy && last && last.state !== 'complete'
  return (
    <details className="window-meter" data-tone={v.tone} data-risk={v.danger || undefined}>
      <summary aria-label={'上下文用量 ' + label}>
        <span>上下文</span>
        {track(v, label, known, '窗口有效上下文')}
        <span>{label}</span>
        {v.danger && <strong>空间紧张</strong>}
        {warning && (
          <span role="status" className="window-status">
            {warning}
          </span>
        )}
        {busy && m && m.percent >= 90 && <strong>模型 {m.label}</strong>}
        {interrupted && (
          <span role="status" className="window-status">
            上一轮未完成，请先核对现场
          </span>
        )}
      </summary>
      <div className="window-details">
        <div>
          <b>窗口历史</b>
          <span>{info ? amount(info) : empty ? '0 / 256,000 tokens' : reason}</span>
        </div>
        {info && <span>按已核验的 {info.turns} 轮对话与任务估算。长历史整理后保留本机原文。</span>}
        {!!info?.excluded && (
          <span>按当前授权或旧版来源核验，另有 {info.excluded} 轮只保留在本机。</span>
        )}
        {!!info?.partial && <span>其中 {info.partial} 轮只恢复可核验部分，未沿用受限答复。</span>}
        <div className="model-meter" data-tone={m?.tone} data-risk={m?.danger || undefined}>
          <b>
            {busy ? '当前模型' : '上次模型'}
            {m ? ' · ' + m.label : ''}
          </b>
          {m && track(m, m.label, true, '模型上下文')}
          <span>{live ? amount(live) : '暂无报告'}</span>
        </div>
        <span>模型用量含工具和缓存，重建后按新请求核算。达到 90% 时等待安全压缩。</span>
        {info?.shortened && <span>本次请求按模型可用容量缩短，窗口历史保留。</span>}
        {last && (
          <>
            <div>
              <span>最近计量{info?.model?.model ? ' · ' + info.model.model : ''}</span>
              <span>{time(info.model?.at)}</span>
            </div>
            <div>
              <span>运行实例重建</span>
              <span>{time(info.rebuilt)}</span>
            </div>
            <div>
              <span>窗口整理</span>
              <span>{time(info.compacted)}</span>
            </div>
            <div>
              <span>模型压缩</span>
              <span>{time(info.nativeCompact)}</span>
            </div>
            {!!info.priorSize && (
              <span>
                上次窗口整理约从 {number.format(info.priorSize)} 减至{' '}
                {number.format(info.foldedSize ?? 0)} tokens。
              </span>
            )}
            {info.billing && (
              <span>
                本窗口累计 {number.format(info.billing.reports)} 次用量报告，输入{' '}
                {number.format(info.billing.input)}（含缓存 {number.format(info.billing.cached)}
                ），输出 {number.format(info.billing.output)} tokens。仅统计返回用量的请求。
              </span>
            )}
            {interrupted && (
              <span>
                上轮插件回执成功 {last.completed} 次，失败 {last.failed} 次，待核验 {last.pending}{' '}
                次。没有自动重试。
              </span>
            )}
          </>
        )}
      </div>
    </details>
  )
}

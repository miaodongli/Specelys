import { CaretRight, CheckCircle, WarningCircle } from '@phosphor-icons/react'
import type { Message } from './library'
import { Command } from './Workspace'
import { Answer } from './LazyAnswer'

import { shellTag, isActivity } from './activities'

export function Activity({ messages, start }: { messages: Message[]; start: number }) {
  if (isActivity(messages[start - 1])) return null
  const rows: Message[] = []
  let commands = 0,
    operations = 0,
    research = 0,
    warnings = 0,
    latest = ''
  for (let i = start; isActivity(messages[i]); i++) {
    const item = messages[i]
    rows.push(item)
    if (item.role === 'error' || item.activity === 'research-warning') warnings++
    if (item.role === 'summary') latest = item.text.replace(/[#*_\n]+/g, ' ').trim()
    else if (item.activity) research++
    else if (item.text.startsWith(shellTag)) commands++
    else operations++
  }
  // These counts are derived locally. Only a provider's public summary or
  // public progress message can supply the optional text next to them.
  const activity = [
    commands ? commands + ' 条命令' : '',
    operations ? operations + ' 次插件操作' : '',
    research ? research + ' 次研究记录操作' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <details className="turn-activity">
      <summary>
        <CaretRight weight="bold" />
        <span>{activity || '进度摘要'}</span>
        {warnings > 0 && (
          <span className="activity-notice" title="展开查看操作提示">
            <WarningCircle /> {warnings} 条提示
          </span>
        )}
        {!!latest && <span className="activity-preview">{latest}</span>}
      </summary>
      <div className="activity-body">
        {rows.map((row, i) =>
          row.role === 'summary' ? (
            <div className="activity-summary" key={i}>
              <Answer text={row.text} />
            </div>
          ) : row.role === 'error' || row.activity === 'research-warning' ? (
            <div key={i} className="msg error">
              <WarningCircle />
              {row.text}
            </div>
          ) : row.text.startsWith(shellTag) ? (
            <Command key={i} text={row.text.slice(shellTag.length)} />
          ) : (
            <div key={i} className="msg tool">
              <CheckCircle />
              {row.text}
            </div>
          ),
        )}
      </div>
    </details>
  )
}

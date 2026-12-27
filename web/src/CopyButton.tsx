import { Check, CopySimple, WarningCircle } from '@phosphor-icons/react'
import { useState, useEffect } from 'react'

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function CopyButton({
  text,
  label,
  visible = false,
}: {
  text: string
  label: string
  visible?: boolean
}) {
  const [result, set] = useState<boolean>()
  useEffect(() => {
    if (result === undefined) return
    const timer = setTimeout(() => set(undefined), 1800)
    return () => clearTimeout(timer)
  }, [result])
  const Icon = result === undefined ? CopySimple : result ? Check : WarningCircle
  const note = result === undefined ? label : result ? '已复制' : '未能复制，请手动选择'
  return (
    <button
      type="button"
      title={note}
      aria-label={note}
      onClick={async () => set(await copyText(text))}
    >
      <Icon />
      {visible && <span>{note}</span>}
      {!visible && result !== undefined && (
        <span className="copy-hint" role="status">
          {note}
        </span>
      )}
    </button>
  )
}

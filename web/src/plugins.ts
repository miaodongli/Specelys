import { useCallback, useEffect, useRef, useState } from 'react'

export type PluginAction = 'install' | 'update' | 'enable' | 'disable' | 'uninstall'
export type Plugin = {
  id: string
  name: string
  version: string
  description: string
  generation?: string
  sha256?: string
  update?: boolean
  broken?: boolean
  category?: string
  author: string
  size: number
  permissions: string[]
  installed: boolean
  enabled: boolean
  available: boolean
  installedVersion?: string
}

export async function registry(
  change?: { id: string; action: PluginAction; generation?: string; sha256?: string } | File,
): Promise<Plugin[]> {
  const result = await fetch(change instanceof File ? '/api/plugins/import' : '/api/plugins', {
    method: change ? 'POST' : 'GET',
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      'X-SPS': 'workbench',
      'Content-Type': change instanceof File ? 'application/gzip' : 'application/json',
    },
    body: change instanceof File ? change : change ? JSON.stringify(change) : undefined,
  })
  const data = await result.json().catch(() => null)
  if (!result.ok || !Array.isArray(data?.plugins))
    throw Error(data?.error || '无法读取本机插件目录，请检查 SPS 服务。')
  return data.plugins
}
export function usePlugins() {
  const [plugins, set] = useState<Plugin[]>([])
  const [loading, wait] = useState(true)
  const [busy, doing] = useState('')
  const [error, report] = useState('')
  const sequence = useRef(0)
  const pending = useRef(false)
  const channel = useRef<BroadcastChannel | null>(null)
  const refresh = useCallback(async () => {
    if (pending.current) return
    const token = ++sequence.current
    try {
      const list = await registry()
      if (sequence.current === token) {
        set(list)
        report('')
      }
    } catch {
      if (sequence.current === token) report('无法连接插件目录，请检查本机服务。')
    } finally {
      if (sequence.current === token) wait(false)
    }
  }, [])
  useEffect(() => {
    const bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sps-plugins') : null
    channel.current = bc
    if (bc) bc.onmessage = refresh
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, 15000)
    window.addEventListener('focus', refresh)
    void refresh()
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      bc?.close()
      channel.current = null
    }
  }, [refresh])
  async function change(id: string, action: PluginAction | File) {
    if (pending.current) return false
    pending.current = true
    sequence.current++
    report('')
    doing(id)
    try {
      const p = plugins.find((p) => p.id === id)
      set(
        await registry(
          action instanceof File
            ? action
            : { id, action, generation: p?.generation, sha256: p?.sha256 },
        ),
      )
      channel.current?.postMessage('refresh')
      return true
    } catch (e) {
      try {
        set(await registry())
      } catch {}
      report(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : '插件操作未确认，请重新打开插件市场查看状态。',
      )
      return false
    } finally {
      pending.current = false
      wait(false)
      doing('')
    }
  }
  return {
    plugins,
    loading,
    busy,
    error,
    onAction: (id: string, action: PluginAction) => change(id, action),
    onImport: (f: File) => change(f.name, f),
    refresh,
  }
}

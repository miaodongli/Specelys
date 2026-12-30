import { useCallback, useEffect, useRef, useState } from 'react'

export type PluginAction = 'install' | 'update' | 'enable' | 'disable' | 'uninstall' | 'all'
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
  projects?: string[] | null
  digest?: string
  artwork?: boolean
}

export function forProject(p: Plugin, id?: string) {
  return p.enabled && (!p.projects || (!!id && p.projects.includes(id)))
}
export type Replacement = { plugin: string; generation: string }
export type Preview = {
  platform: string
  name: string
  id: string
  version: string
  digest: string
  permissions: string[]
  author: string
}
export async function preview(file: File | string): Promise<Preview> {
  const res = await fetch(
    '/api/plugins/preview' + (typeof file === 'string' ? '?id=' + encodeURIComponent(file) : ''),
    {
      method: 'POST',
      body: typeof file === 'string' ? null : file,
      headers: { 'X-SPS': 'workbench' },
      mode: 'same-origin',
      redirect: 'error',
      credentials: 'omit',
    },
  )
  const data = await res.json()
  if (!res.ok || !data?.digest) throw Error(data?.error || '无法检查这个插件包。')
  return data
}
export async function registry(
  change?:
    | {
        id: string
        action: PluginAction
        generation?: string
        sha256?: string
        project?: string
        disabled?: boolean
      }
    | File,
  project?: string,
  digest?: string,
  disabled = false,
  replace?: Replacement,
): Promise<Plugin[]> {
  const params = new URLSearchParams()
  if (replace) {
    params.set('plugin', replace.plugin)
    params.set('generation', replace.generation)
  }
  if (project) params.set('project', project)
  if (disabled) params.set('disabled', 'true')
  if (digest) params.set('digest', digest)
  const result = await fetch(
    change instanceof File ? '/api/plugins/import?' + params : '/api/plugins',
    {
      method: change ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'X-SPS': 'workbench',
        'Content-Type': change instanceof File ? 'application/gzip' : 'application/json',
      },
      body: change instanceof File ? change : change ? JSON.stringify(change) : undefined,
    },
  )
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
  async function change(
    id: string,
    action: PluginAction | File,
    project?: string,
    digest?: string,
    disabled = false,
    replace?: Replacement,
  ) {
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
            : {
                id,
                action,
                generation: p?.generation,
                sha256: digest || p?.sha256,
                project,
                disabled,
              },
          project,
          digest,
          disabled,
          replace,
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
    onAction: (
      id: string,
      action: PluginAction,
      project?: string,
      digest?: string,
      disabled?: boolean,
    ) => change(id, action, project, digest, disabled),
    onImport: (
      f: File,
      project?: string,
      digest?: string,
      disabled?: boolean,
      replace?: Replacement,
    ) => change(replace?.plugin ?? f.name, f, project, digest, disabled, replace),
    async changed() {
      await refresh()
      channel.current?.postMessage('refresh')
    },
    refresh,
  }
}

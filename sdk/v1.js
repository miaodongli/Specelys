/* SPS plugin API v1. Include this file inline in the standalone GUI. */
;(() => {
  'use strict'
  const waiting = new Map(),
    calls = new Map()
  let api,
    port,
    instance,
    currentDocument,
    appearance = null
  function view() {
    if (port && currentDocument && api?.view && api?.restoreView)
      send({ type: 'view', document: currentDocument, view: api.view() })
  }
  // Only data crosses the port. The plugin owns its CSS and layout.
  const sizes = {
    fontSize: 'font',
    uiSize: 'ui',
    subSize: 'sub',
    metaSize: 'meta',
    codeSize: 'code',
  }
  const inks = ['surface', 'text', 'muted', 'border', 'accent', 'wash', 'onAccent']
  function announceAppearance() {
    if (!appearance || !api?.appearanceChanged) return
    try {
      api.appearanceChanged(appearance)
    } catch (error) {
      console.error('外观更新失败', error)
    }
  }
  function applyAppearance(a) {
    if (!a || a.version !== 1 || !['light', 'dark'].includes(a.theme)) return
    if (!Number.isInteger(a.fontSize) || a.fontSize < 12 || a.fontSize > 22) return
    const next = { version: 1, theme: a.theme }
    for (const key of Object.keys(sizes)) {
      if (!Number.isFinite(a[key]) || a[key] < 8 || a[key] > 64) return
      next[key] = a[key]
    }
    const colors = {}
    for (const key of inks) {
      const value = a.colors?.[key]
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return
      colors[key] = value
    }
    next.colors = Object.freeze(colors)
    if (appearance && JSON.stringify(next) === JSON.stringify(appearance)) return
    const root = document.documentElement
    root.dataset.spsTheme = next.theme
    for (const [key, role] of Object.entries(sizes)) {
      root.style.setProperty('--sps-' + role + '-size', next[key] + 'px')
    }
    for (const key of inks) {
      const role = key === 'onAccent' ? 'on-accent' : key
      root.style.setProperty('--sps-color-' + role, colors[key])
    }
    appearance = Object.freeze(next)
    announceAppearance()
  }
  const send = (message) => {
    if (!port) throw Error('工作台连接已关闭')
    port.postMessage({ ...message, instance })
  }
  function request(payload, signal) {
    if (signal?.aborted) return Promise.reject(signal.reason)
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (!waiting.delete(id)) return
        send({ type: 'cancelJob', id })
        reject(new DOMException('已停止', 'AbortError'))
      }
      signal?.addEventListener('abort', abort, { once: true })
      waiting.set(id, (response) => {
        signal?.removeEventListener('abort', abort)
        if (response.error) reject(Error(response.error))
        else resolve(response.result)
      })
      send({ ...payload, id })
    })
  }
  const state = () => {
    if (api && port) {
      send({ type: 'state', state: api.snapshot() })
      view()
    }
  }
  const changed = (summary, affects = true) => {
    state()
    if (port) send({ type: 'changed', summary, affects })
  }
  async function receive({ data: m }) {
    if (!m || m.instance !== instance) return
    if (m.type === 'appearance') return applyAppearance(m.appearance)
    if (m.type === 'document') {
      currentDocument = m.document
      return view()
    }
    if (m.type === 'restoreView' && m.document === currentDocument) {
      api.restoreView?.(m.view)
      return view()
    }
    if (m.type === 'response') {
      const callback = waiting.get(m.id)
      waiting.delete(m.id)
      callback?.(m)
    }
    if (m.type === 'cancel') calls.get(m.call)?.abort()
    if (m.type === 'saved') {
      api.saved?.(m.path, m.version)
      state()
    }
    // This channel has no run(), file destination, approval or saved() callback.
    // The guest serializes a local copy or restores into an empty instance.
    if (
      m.type === 'draft' &&
      api?.draft &&
      api.restoreDraft &&
      m.document === currentDocument &&
      !calls.has(m.call)
    ) {
      const ctrl = new AbortController()
      calls.set(m.call, ctrl)
      try {
        const { signal } = ctrl
        const before = api.snapshot().version
        if (before !== m.version) throw Error('stale')
        let output
        if (m.action === 'capture') {
          output = await api.draft({ signal })
          if (!(output instanceof Blob) || !output.size || api.snapshot().version !== before)
            throw Error('stale')
        } else if (m.action === 'restore' && m.data instanceof Blob && !api.snapshot().dirty) {
          await api.restoreDraft(m.data, { signal })
          state()
          if (!api.snapshot().dirty) throw Error('dirty')
        } else throw Error('invalid')
        signal.throwIfAborted()
        if (currentDocument !== m.document) throw Error('stale')
        send({
          type: 'draftReply',
          call: m.call,
          document: m.document,
          result: { ok: true, output, version: api.snapshot().version },
        })
      } catch {
        send({ type: 'draftReply', call: m.call, document: m.document, result: { ok: false } })
      } finally {
        calls.delete(m.call)
      }
      return
    }
    if (m.type !== 'execute' || !api || calls.has(m.call)) return
    const controller = new AbortController()
    calls.set(m.call, controller)
    const { signal } = controller
    const context = {
      signal,
      files: m.files,
      actor: m.actor,
      document: m.document,
      call: m.call,
      run(params, files = [], taskSignal) {
        return request(
          { type: 'worker', call: m.call, document: m.document, params, files },
          taskSignal ? AbortSignal.any([signal, taskSignal]) : signal,
        )
      },
    }
    try {
      const result = await api.execute(m.operation, m.params, context)
      signal.throwIfAborted()
      state()
      send({ type: 'reply', call: m.call, document: m.document, result })
    } catch (error) {
      state()
      send({
        type: 'reply',
        call: m.call,
        document: m.document,
        result: {
          ok: false,
          code: signal.aborted ? 'cancelled' : error?.code || 'plugin_error',
          summary: signal.aborted ? '已停止' : String(error?.message || '插件操作失败'),
        },
      })
    } finally {
      calls.delete(m.call)
    }
  }
  function ready() {
    if (!api || !port) return
    const capabilities = ['appearance/1']
    if (typeof api.draft === 'function' && typeof api.restoreDraft === 'function')
      capabilities.push('draft/1')
    if (api.view && api.restoreView) capabilities.push('view/1')
    send({ type: 'ready', capabilities, state: api.snapshot() })
    api.ready?.()
  }
  window.addEventListener('message', (event) => {
    if (port || event.source !== parent || event.data?.type !== 'sps/1' || !event.ports[0]) return
    instance = event.data.instance
    port = event.ports[0]
    port.onmessage = receive
    applyAppearance(event.data.appearance)
    ready()
  })
  window.SPS = Object.freeze({
    get appearance() {
      return appearance
    },
    attach(implementation) {
      if (
        api ||
        typeof implementation?.execute !== 'function' ||
        typeof implementation?.snapshot !== 'function'
      )
        throw Error('请提供唯一的工程与操作入口')
      api = implementation
      announceAppearance()
      ready()
    },
    async action(operation, params = {}, files = []) {
      // Materialize only user-selected files inside the sandbox. Chromium
      // cannot stream file-backed handles cloned through an opaque frame
      // across HTTP/1.1. Do not grant the guest same-origin access.
      if (files.reduce((n, file) => n + file.size, 0) > 100000000)
        throw Error('一次选择的文件不能超过 100 MB。')
      files = await Promise.all(
        files.map(
          async (file) =>
            new File([await file.arrayBuffer()], file.name, {
              type: file.type,
              lastModified: file.lastModified,
            }),
        ),
      )
      return request({ type: 'manual', operation, params, files }).then((result) => {
        if (!result.ok)
          throw Object.assign(Error(result.summary || '操作未完成'), { code: result.code })
        return result
      })
    },
    state,
    view,
    changed,
  })
})()

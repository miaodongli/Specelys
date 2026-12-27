// A live response is independent of background-tab timers. Closing a tab or
// entering the back/forward cache releases its connection even without unload.
let page: AbortController | undefined

async function connect(signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      const response = await fetch('/api/lifecycle', {
        headers: { 'X-SPS': 'workbench' },
        signal,
        cache: 'no-store',
        mode: 'same-origin',
      })
      if (!response.ok || !response.body) return
      const reader = response.body.getReader()
      while (!(await reader.read()).done) {
        // Drain keep-alives without retaining any data.
      }
    } catch {
      // Reconnect after a dropped connection while this document is still open.
    }
    if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1200))
  }
}

function registerPage() {
  if (page) return
  page = new AbortController()
  void connect(page.signal)
}

window.addEventListener('pagehide', () => {
  page?.abort()
  page = undefined
})
window.addEventListener('pageshow', registerPage)
registerPage()

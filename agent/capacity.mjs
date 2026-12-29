import catalog from './models.json' with { type: 'json' }

export const defaultWindow = 256000
export function tokenWindow(provider, model, declared) {
  const builtin = !provider?.startsWith('custom_') && catalog.models.find((m) => m.slug === model)
  const candidates = [builtin?.context_window, declared].filter(
    (n) => Number.isSafeInteger(n) && n >= 1024,
  )
  if (!candidates.length) return defaultWindow
  // Align with Core's usable window, not cumulative billing. The 10% before
  // the end of this usable budget is for ongoing output/tool calls.
  const usable = Math.floor(
    (Math.min(...candidates) * (builtin?.effective_context_window_percent ?? 95)) / 100,
  )
  return Math.min(defaultWindow, usable)
}
export const trigger = (capacity) => Math.floor((capacity * 9) / 10)

// This is explicitly an estimate when the provider does not report usage.
// Admission uses a separate, conservative UTF-8 upper bound.
export function estimate(text) {
  const ascii = (text.match(/[\x00-\x7f]/g) || []).length
  return Math.ceil(ascii / 3.5 + (text.length - ascii) * 1.3)
}

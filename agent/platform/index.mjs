// Platform selection and capabilities used by the local agent, never exposed to a plugin.
export { host } from './target.mjs'
export * as files from './files.mjs'
import { host } from './target.mjs'
export const locations = host.os==='win32' ? await import('./windows/locations.mjs') : await import('./unix/locations.mjs')
export * as vault from './vault.mjs'
export { guardBridge } from './linux/sandbox.mjs'
export * as sandbox from './linux/sandbox.mjs'

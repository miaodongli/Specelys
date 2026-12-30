// Platform selection and capabilities used by the local agent, never exposed to a plugin.
export { host } from './target.mjs'
export const commandDialect = host.native ? (host.os === 'win32' ? 'cmd.exe' : 'POSIX sh') : null
export * as files from './files.mjs'
import { host } from './target.mjs'
export const locations =
  host.os === 'win32'
    ? await import('./windows/locations.mjs')
    : await import('./unix/locations.mjs')
export * as vault from './vault.mjs'
export const sandbox = host.native
  ? await import('./desktop-sandbox.mjs')
  : await import('./linux/sandbox.mjs')
export const { guardBridge } = sandbox

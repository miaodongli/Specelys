// Shared binding for privileged host calls that have no portable Node API.
// The distribution verifies this module's digest before loading it.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { host } from './target.mjs'
import { nativeRoot } from './distribution.mjs'
export const windows = host.os === 'win32'
export const darwin = host.os === 'darwin'
export const native = host.native
  ? createRequire(import.meta.url)(join(nativeRoot, 'bin', 'sps-native.node'))
  : null
export const winName = (part) =>
  !(
    /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)
  )

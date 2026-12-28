// Platform selection and capabilities used by the local agent, never exposed to a plugin.
export { host } from './target.mjs'
export * as files from './linux/files.mjs'
export * as locations from './linux/locations.mjs'
export * as vault from './linux/vault.mjs'
export { guardBridge } from './linux/sandbox.mjs'
export * as sandbox from './linux/sandbox.mjs'

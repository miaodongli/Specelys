// Importing host fails closed before any native action on unsupported targets.
export { host } from '../../agent/platform/target.mjs'
export * from './linux.mjs'

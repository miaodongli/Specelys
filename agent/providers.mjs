import catalog from './models.json' with { type: 'json' }
import { BlockList, isIP } from 'node:net'

import { PublicError } from './errors.mjs'
export { PublicError }

export const isCustom = (provider) =>
  typeof provider === 'string' && /^custom_[a-f0-9]{32}$/.test(provider)
// Only the normal, public metered API hosts. These values cannot be
// overridden by connection records or the browser. No subscription routes.
export const metered = Object.freeze({
  glm: 'https://open.bigmodel.cn/api/paas/v4',
  kimi: 'https://api.moonshot.cn/v1',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
})
export const isMetered = (provider) =>
  typeof provider === 'string' && Object.hasOwn(metered, provider)
export const presets = (provider) =>
  isMetered(provider)
    ? catalog.models
        .filter((row) => row.slug.startsWith(provider))
        .map((row) => ({ id: row.slug, name: row.display_name }))
    : []
export const isProvider = (provider) =>
  ['codex', 'openai', 'deepseek'].includes(provider) || isMetered(provider) || isCustom(provider)

export function validateKey(key) {
  if (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key))
    throw new PublicError('请在「设置」填写有效的 API 密钥。')
  return key
}

export function validModelId(value) {
  return (
    typeof value === 'string' &&
    value.length <= 160 &&
    !value.includes('..') &&
    /^\w[\w.:-]*(?:\/\w[\w.:-]*)*$/.test(value)
  )
}

const reserved = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  reserved.addSubnet(network, prefix)
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
])
  reserved.addSubnet(network, prefix, 'ipv6')

function publicHost(host) {
  if (host.startsWith('[')) {
    const ip = host.slice(1, -1)
    return isIP(ip) === 6 && /^[23][a-f0-9]{3}:/.test(ip) && !reserved.check(ip, 'ipv6')
  }
  if (isIP(host) === 4) return !reserved.check(host)
  if (
    host.length > 253 ||
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|local|localdomain|lan|internal|home|home\.arpa)$/.test(host)
  )
    return false
  return host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
}

// Accept an API root only. Reject URL syntax that may change the destination
// or escape the fixed configuration string before WHATWG URL normalization.
export function validEndpoint(value) {
  const invalid = () =>
    new PublicError('请填写公网 HTTPS API 根地址，不要包含登录信息、查询参数或片段。')
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    !/^https:\/\/[a-z0-9.\[\]:-]+(?:\/[a-z0-9._~-]+)*\/?$/i.test(value) ||
    /:(?:\/|$)/.test(value.slice(8)) ||
    value.includes('..') ||
    /\/\.(?:\/|$)/.test(value)
  )
    throw invalid()
  let url
  try {
    url = new URL(value)
  } catch {
    throw invalid()
  }
  if (url.protocol !== 'https:' || url.port === '0' || !publicHost(url.hostname)) throw invalid()
  return url.href.replace(/\/$/, '')
}

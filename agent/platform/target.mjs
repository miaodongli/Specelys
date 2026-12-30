// Native operating-system contracts. Changing a package.json filter alone never
// enables an unsupported combination.
function target(id, triple) {
  const [os, cpu] = id.split('-')
  return Object.freeze({
    id,
    os,
    cpu,
    target: triple,
    package: 'specelys-' + id,
    backend: os === 'win32' ? 'sps-server.exe' : 'sps-server',
    native: os !== 'linux',
    runtime: 'codex',
    variant: 'codex-app-server',
  })
}
const supported = Object.freeze([
  target('linux-x64', 'x86_64-unknown-linux-musl'),
  target('win32-x64', 'x86_64-pc-windows-msvc'),
  target('darwin-arm64', 'aarch64-apple-darwin'),
])
export const targets = supported
export function selectHost(os = process.platform, cpu = process.arch) {
  const platform = supported.find((t) => t.os === os && t.cpu === cpu)
  if (!platform) throw Error('SPS 尚未提供 ' + os + '-' + cpu + ' 的完整隔离环境，已拒绝启动。')
  return platform
}
export const host = selectHost()

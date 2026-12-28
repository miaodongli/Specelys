// A platform is eligible only once both the backend and its isolation
// implementation are available. Cross builds must select an explicit target.
const supported = Object.freeze({
  'linux-x64': Object.freeze({
    id: 'linux-x64',
    target: 'x86_64-unknown-linux-musl',
    backend: 'sps-server',
    runtime: 'codex',
    variant: 'codex-app-server',
  }),
})
export function selectHost(os = process.platform, cpu = process.arch) {
  const id = os + '-' + cpu
  if (!Object.hasOwn(supported, id))
    throw Error('SPS 尚未提供 ' + id + ' 的完整隔离环境，已拒绝启动。')
  return supported[id]
}
export const host = selectHost()

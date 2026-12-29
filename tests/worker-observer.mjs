// Test-only. Follow children of this launcher's server, never unrelated jobs.
// Collect worker IDs and counts without saving file names or input values.
import { readFileSync, readlinkSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
function safe(read, alt = '') {
  try {
    return read()
  } catch {
    return alt
  }
}

// Read only descendants of this synthetic launch. The start tick also
// distinguishes a reused PID. No application-wide process inventory.
export function coreProcesses(launcher) {
  const queue = [launcher],
    result = []
  for (const pid of queue) {
    queue.push(...children(pid))
    if (!/^codex(?:-app-serve[r]?)?$/.test(read('/proc/' + pid + '/comm').trim())) continue
    const start = read('/proc/' + pid + '/stat').split(' ')[21]
    if (start) result.push(pid + '@' + start)
  }
  return result
}
const list = (dir) => safe(() => readdirSync(dir), [])
const read = (dir) => safe(() => readFileSync(dir, 'utf8'))
function children(pid) {
  const root = '/proc/' + pid + '/task'
  return list(root).flatMap((t) =>
    read(join(root, t, 'children'))
      .trim()
      .split(/\s+/)
      .filter(Boolean),
  )
}
export function observe(launcher, home) {
  const server = children(launcher).find(
    (p) => read('/proc/' + p + '/comm').trim() === 'sps-server',
  )
  if (!server) throw Error('没有找到测试实例')
  const jobs = new Map()
  const root = home + '/.specelys/plugins-v1/'
  let overlap = 0,
    peakWorkers = 0
  const sample = () => {
    const active = new Set()
    const grouped = new Set()
    for (const pid of children(server)) {
      const args = read('/proc/' + pid + '/cmdline').split('\0')
      if (!args[0].endsWith('/bwrap')) continue
      const dir = args.find((x) => x.startsWith(root))
      if (!dir) continue
      const plugin = dir.slice(root.length)
      const work = args[args.indexOf('--bind') + 1]
      const id = safe(() => JSON.parse(read(work + '/request.json')).job)
      if (!id) continue
      grouped.add(plugin)
      active.add(id)
      if (!jobs.has(id)) jobs.set(id, { id, plugin, work, pid, start: Date.now() })
      jobs.get(id).last = Date.now()
    }
    peakWorkers = Math.max(peakWorkers, active.size)
    if (grouped.size > 1) overlap++
    return active.size
  }
  const loop = setInterval(sample, 20).unref()
  return () => {
    clearInterval(loop)
    const running = sample()
    const fd = '/proc/' + server + '/fd'
    const paths = list(fd).map((x) => safe(() => readlinkSync(fd + '/' + x)))
    const handles = paths.filter((x) => x.includes('/sps-plugin-') || x.includes(root)).length
    return {
      overlap,
      peakWorkers,
      running,
      handles,
      jobs: [...jobs.values()].map(({ id, work, pid, ...rest }) => ({
        id,
        ...rest,
        exists: existsSync(work + '/..'),
        alive: existsSync('/proc/' + pid),
      })),
    }
  }
}

// Only a child of this very fixture with the dedicated synthetic HOME and
// loopback endpoint is eligible. Never target an instance found by port.
export function crashFixtureServer(launcher, home, endpoint) {
  const candidates = children(launcher).filter(
    (p) => read('/proc/' + p + '/comm').trim() === 'sps-server',
  )
  if (candidates.length !== 1) throw Error('未找到唯一的隔离测试服务')
  const pid = candidates[0]
  const env = read('/proc/' + pid + '/environ').split('\0')
  if (
    !env.includes('HOME=' + home) ||
    !env.includes('SPS_TEST_RESPONSES_URL=' + endpoint) ||
    !env.includes('SPS_PORT=0') ||
    !children(launcher).includes(pid)
  )
    throw Error('隔离测试服务身份不符')
  process.kill(Number(pid), 'SIGKILL')
}

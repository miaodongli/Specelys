// The launcher is deliberately independent of the agent and its model catalog.
import { host } from '../target.mjs'
import { spawn } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { createConnection } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
const wsl = release().toLowerCase().includes('microsoft')

// Linux can accept connections before Windows has forwarded the WSL port.
// Probe only our literal loopback URL, without curl profiles, proxy or redirects.
// A missing interoperability layer must not prevent a Linux-only launch.
export async function browserReady(url, alive) {
  const curl = '/mnt/c/Windows/System32/curl.exe'
  if (!wsl || !existsSync(curl)) return true
  const until = performance.now() + 3000
  while (alive() && performance.now() < until) {
    const code = await new Promise((resolve) => {
      const poll = spawn(
        curl,
        ['-q', '--noproxy', '*', '--silent', '--fail', '--head', '--max-time', '0.35', url],
        { stdio: 'ignore', windowsHide: true, timeout: 700 },
      )
      poll.once('error', () => resolve(-1))
      poll.once('close', resolve)
    })
    if (code === 0 || code === -1 || code === 126 || code === 127) return true
    await delay(90)
  }
  return false
}

export function openBrowser(url) {
  const cmd =
    wsl && existsSync('/mnt/c/Windows/System32/rundll32.exe')
      ? ['/mnt/c/Windows/System32/rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : ['xdg-open', url]
  const browser = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', detached: true })
  const fallback = () => console.error('无法自动打开浏览器，请使用上面的本机地址。')
  browser.once('error', fallback)
  browser.once('exit', (code) => {
    if (code) fallback()
  })
  browser.unref()
}

function socketPath(port) {
  const uid = process.getuid()
  const dir = '/tmp/specelys-' + uid
  const meta = lstatSync(dir, { throwIfNoEntry: false })
  if (!meta) return
  if (!meta.isDirectory() || meta.uid !== uid || (meta.mode & 0o077) !== 0)
    throw new Error('SPS 控制目录的所有者或权限不正确。')
  const path = dir + '/web-' + port + '.sock'
  const socket = lstatSync(path, { throwIfNoEntry: false })
  if (!socket) return
  if (!socket.isSocket() || socket.uid !== uid) throw new Error('SPS 控制路径已被占用。')
  return path
}

// Commands never go over HTTP. Only a verified same-user socket may receive them.
export async function localRequest(port, command, version) {
  const path = socketPath(port)
  if (!path) return
  return new Promise((resolve, reject) => {
    const client = createConnection(path)
    let data = ''
    client.setTimeout(2000, () => client.destroy(new Error('SPS 控制请求超时。')))
    client.on('error', (e) => {
      if (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') resolve()
      else reject(e)
    })
    client.once('connect', () => client.write(command + ' ' + version + '\n'))
    client.setEncoding('utf8').on('data', (part) => {
      data += part
      if (data.length > 2048) client.destroy(new Error('SPS 状态响应无效。'))
    })
    client.once('end', () => resolve(data))
  })
}
export const controlPresent = (port) => Boolean(socketPath(port))
export function startServer(port) {
  const binary = fileURLToPath(new URL('../../../bin/' + host.backend, import.meta.url))
  const root = fileURLToPath(new URL('../../../web-dist/', import.meta.url))
  if (!existsSync(binary) || !existsSync(root + 'index.html'))
    throw new Error('缺少构建产物，请安装完整的 SPS 本机包。')
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      SPS_WEB_ROOT: root,
      SPS_PORT: String(port),
      SPS_WATCH_LAUNCHER: '1',
      SPS_NODE: process.execPath,
      SPS_BRIDGE: fileURLToPath(new URL('../../bridge.mjs', import.meta.url)),
    },
    // This pipe carries no messages. EOF tells Rust that even a SIGKILLed launcher is gone.
    stdio: ['pipe', 'pipe', 'inherit'],
  })

  let stopping = false
  function stop() {
    if (stopping) return
    stopping = true
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 6000).unref()
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop)

  return { child, stopping: () => stopping }
}

#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, lstatSync } from 'node:fs'
import { createConnection } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import manifest from '../package.json' with { type: 'json' }

const usage = `Specelys · SPS 本机科研工作台
保护科研数据的自主权，把时间还给科研人员。

用法  sps web [--port <端口>] [--no-open]
      sps status [--port <端口>]
      sps stop [--port <端口>]

  web         启动工作台或复用当前用户的同版本实例
  status      查看运行状态、标签页和任务数量
  stop        停止工作台，有任务时保留运行
  --port      默认 17836，web 指定 0 时分配临时端口
  --no-open   只打印访问地址，不打开浏览器

仅监听 127.0.0.1。关闭最后一页且任务结束后，约 10 秒自动退出。Ctrl+C 立即结束。
Agent 首次发送消息时启动。选择 ChatGPT 在 SPS 中独立登录，或使用 OpenAI、DeepSeek API 密钥。
使用包内 Agent，无需安装 Codex。通用命令在 /work 执行。
选中项目后，/work 就是所选文件夹。未选项目时，临时文件仅在当前会话保留。
在「插件」中从外部市场安装或导入离线包。工程由对应插件打开，手动保存到项目文件夹。
插件结果可按需交给当前模型。停用或卸载插件保留已保存的文件。`

const wsl = release().toLowerCase().includes('microsoft')

// Linux can accept connections before Windows has forwarded the WSL port.
// Probe only our literal loopback URL, without curl profiles, proxy or redirects.
// A missing interoperability layer must not prevent a Linux-only launch.
async function windowsReady(url, alive) {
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

function openBrowser(url) {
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
async function control(port, command) {
  const path = socketPath(port)
  if (!path) return
  const reply = await new Promise((resolve, reject) => {
    const client = createConnection(path)
    let data = ''
    client.setTimeout(2000, () => client.destroy(new Error('SPS 控制请求超时。')))
    client.on('error', (e) => {
      if (e.code === 'ECONNREFUSED' || e.code === 'ENOENT') resolve()
      else reject(e)
    })
    client.once('connect', () => client.write(command + ' ' + manifest.version + '\n'))
    client.setEncoding('utf8').on('data', (part) => {
      data += part
      if (data.length > 2048) client.destroy(new Error('SPS 状态响应无效。'))
    })
    client.once('end', () => resolve(data))
  })
  if (reply === undefined) return
  let info
  try {
    info = JSON.parse(reply)
  } catch {
    throw new Error('未能确认 SPS 实例，已取消操作。')
  }
  if (info?.app !== 'specelys' || info.port !== port)
    throw new Error('未能确认 SPS 实例，已取消操作。')
  if (info.version !== manifest.version)
    throw new Error(`端口 ${port} 上的 SPS ${info.version} 与当前版本 ${manifest.version} 不同，请用原版本停止。`)
  return info
}

function occupied(port) {
  return new Promise((resolve) => {
    const client = createConnection({ host: '127.0.0.1', port })
    client.setTimeout(1000, () => client.destroy())
    client.on('error', () => resolve(false))
    client.once('connect', () => {
      resolve(true)
      client.destroy()
    })
    client.once('close', () => resolve(false))
  })
}

const conflict = (port) =>
  new Error(`端口 ${port} 已被其他服务占用，未复用或停止该服务。可用 --port 指定其他端口。`)

async function manage(port, command) {
  if (!port) throw new Error('请用 --port 指定工作台实际端口。')
  const info = await control(port, 'status')
  if (!info) {
    if (await occupied(port)) throw conflict(port)
    console.log(`SPS 未运行 · 端口 ${port}`)
    return
  }
  if (command === 'status') {
    console.log(`SPS ${info.version} ${info.result === 'ready' ? '运行中' : '停止中'} · http://127.0.0.1:${port}/ · ${info.tabs} 个标签页 · ${info.jobs} 个任务`)
    return
  }
  const reply = await control(port, 'stop')
  if (reply?.result === 'busy') throw new Error('SPS 仍有任务运行，未停止。请等任务结束后再试。')
  if (reply && reply.result !== 'stopping') throw new Error('无法确认 SPS 停止请求。')
  for (let i = 0; i < 40 && socketPath(port); i++) await delay(50)
  if (socketPath(port)) throw new Error('SPS 停止超时，请用 sps status 查看。')
  console.log(`SPS 已停止 · 端口 ${port}`)
}

async function main([command, ...args]) {
  if (!command || ['-h', '--help'].includes(command) || args.includes('--help')) {
    console.log(usage)
    return
  }
  if (command === '--version' || command === '-v') {
    console.log(manifest.version)
    return
  }
  if (!['web', 'status', 'stop'].includes(command)) throw new Error(usage)
  let input = process.env.SPS_PORT || '17836'
  let launch = process.env.SPS_NO_OPEN !== '1'
  while (args.length) {
    const opt = args.shift()
    if (opt === '--port') input = args.shift() ?? ''
    else if (command === 'web' && opt === '--no-open') launch = false
    else throw new Error(usage)
  }
  if (!/^\d{1,5}$/.test(input) || Number(input) > 65535) throw new Error('端口范围为 0 到 65535。')
  const port = Number(input)
  if (command !== 'web') return manage(port, command)

  async function show(base, reused, alive = () => true) {
    const url = base + '/'
    // Port zero without a browser is used by local command-line clients.
    const forwarded = (!launch && port === 0) || (await windowsReady(url, alive))
    if (!alive()) return
    console.log('SPS 工作台  ' + url + '\n' +
      (reused ? '已复用当前工作台' : '仅本机可用 · Ctrl+C 停止服务'))
    if (!forwarded) console.error('WSL 服务已启动，Windows 端口转发尚未就绪。请稍后打开上面的地址。')
    else if (launch) openBrowser(url)
  }
  async function reuse() {
    const info = await control(port, 'open')
    if (!info) return false
    if (info.result !== 'ready') throw new Error('SPS 正在停止，请稍后再试。')
    await show('http://127.0.0.1:' + port, true)
    return true
  }
  if (port && await reuse()) return

  const binary = fileURLToPath(new URL('./sps-server', import.meta.url))
  const root = fileURLToPath(new URL('../web-dist/', import.meta.url))
  if (!existsSync(binary) || !existsSync(root + 'index.html'))
    throw new Error('缺少构建产物，请安装完整的 SPS 本机包。')
  const child = spawn(binary, [], {
    env: {
      ...process.env,
      SPS_WEB_ROOT: root,
      SPS_PORT: String(port),
      SPS_WATCH_LAUNCHER: '1',
      SPS_NODE: process.execPath,
      SPS_BRIDGE: fileURLToPath(new URL('../agent/bridge.mjs', import.meta.url)),
    },
    // This pipe carries no messages. EOF tells Rust that even a SIGKILLed launcher is gone.
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let ready = false,
    busy = false,
    stopping = false
  function stop() {
    if (stopping) return
    stopping = true
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 6000).unref()
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop)
  const output = createInterface({ input: child.stdout })
  output.on('line', (line) => {
    if (line === 'SPS_BUSY') busy = true
    const m = /^SPS_READY (http:\/\/127\.0\.0\.1:\d{1,5})\/?$/.exec(line.trim())
    if (!m || ready || stopping) return
    ready = true
    void show(m[1], false, () => !stopping && child.exitCode === null && child.signalCode === null)
  })
  const code = await new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('无法启动 SPS 本机后端。')))
    child.once('close', resolve)
  })
  if (stopping) return
  if (busy && port) {
    // A concurrent first launch may have bound TCP just before its control socket.
    await delay(150)
    if (await reuse()) return
    throw conflict(port)
  }
  if (!ready) throw new Error('工作台未启动，请检查端口与安装环境。')
  process.exitCode = code ?? 1
}

try {
  await main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

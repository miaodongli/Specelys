#!/usr/bin/env node
import { createInterface } from 'node:readline'
import { createConnection } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
let localRequest, controlPresent, startServer, browserReady, openBrowser, doctor
import manifest from '../package.json' with { type: 'json' }

const usage = `Specelys · SPS 本机科研工作台
保护科研数据的自主权，把时间还给科研人员。

用法  sps web [--port <端口>] [--no-open]
      sps status [--port <端口>]
      sps stop [--port <端口>]
      sps doctor

  web         启动工作台或复用当前用户的同版本实例
  doctor      诊断发行文件、平台与隔离能力
  status      查看运行状态、标签页和任务数量
  stop        停止工作台，有任务时保留运行
  --port      默认 6060，web 指定 0 时分配临时端口
  --no-open   只打印访问地址，不打开浏览器

仅监听 127.0.0.1。关闭最后一页且任务结束后，约 3 秒自动退出。Ctrl+C 立即结束。
Agent 首次发送消息时启动。选择 ChatGPT 在 SPS 中独立登录，或使用 OpenAI、DeepSeek、GLM、Kimi、Qwen 及自定义 API。
使用包内 Agent，无需安装 Codex。通用命令在受限的会话工作副本中执行。
选中项目后，工作副本只含已筛选的普通文件，科研原件仅供本机插件处理。未选项目时，临时文件仅在当前会话保留。
在「插件」中检查并导入下载好的 SPS 离线包。工程由对应插件打开，手动保存到项目文件夹。
仅允许经过核验的摘要和授权字段交给当前模型。停用或卸载插件保留已保存的文件。`

async function control(port, command, expected = manifest.version) {
  const reply = await localRequest(port, command, expected)
  if (reply === undefined) return
  let info
  try {
    info = JSON.parse(reply)
  } catch {
    throw new Error('未能确认 SPS 实例，已取消操作。')
  }
  if (info?.app !== 'specelys' || info.port !== port)
    throw new Error('未能确认 SPS 实例，已取消操作。')
  if (
    info.version !== expected &&
    expected === manifest.version &&
    command !== 'open' &&
    info.result === 'mismatch' &&
    /^0\.(?:19|20)\.\d+(?:-(?:local|rc)\.\d+)?$/.test(info.version)
  )
    return control(port, command, info.version)
  if (info.version !== expected)
    throw new Error(
      `端口 ${port} 上的 SPS ${info.version} 与当前版本 ${manifest.version} 不同，请先保存工作并运行 sps stop。`,
    )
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
    console.log(
      `SPS ${info.version} ${info.result === 'ready' ? '运行中' : '停止中'} · http://127.0.0.1:${port}/ · ${info.tabs} 个标签页 · ${info.jobs} 个任务`,
    )
    return
  }
  const reply = await control(port, 'stop')
  if (reply?.result === 'busy') throw new Error('SPS 仍有任务运行，未停止。请等任务结束后再试。')
  if (reply && reply.result !== 'stopping') throw new Error('无法确认 SPS 停止请求。')
  for (let i = 0; i < 40 && controlPresent(port); i++) await delay(50)
  if (controlPresent(port)) throw new Error('SPS 停止超时，请用 sps status 查看。')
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
  if (!['web', 'status', 'stop', 'doctor'].includes(command)) throw new Error(usage)
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 18)) throw Error('SPS 需要 Node.js 22.18 或更高版本。')
  ;({ localRequest, controlPresent, startServer, browserReady, openBrowser, doctor } =
    await import('../agent/platform/desktop.mjs'))
  if (command === 'doctor' && !args.length) return doctor()
  if (command === 'doctor') throw new Error(usage)
  let input = process.env.SPS_PORT || '6060'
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
    const forwarded = (!launch && port === 0) || (await browserReady(url, alive))
    if (!alive()) return
    console.log(
      'SPS 工作台  ' + url + '\n' + (reused ? '已复用当前工作台' : '仅本机可用 · Ctrl+C 停止服务'),
    )
    if (!forwarded) console.error('服务已启动，浏览器端口转发尚未就绪。请稍后打开上面的地址。')
    else if (launch) openBrowser(url)
  }
  async function reuse() {
    const info = await control(port, 'open')
    if (!info) return false
    if (info.result !== 'ready') throw new Error('SPS 正在停止，请稍后再试。')
    await show('http://127.0.0.1:' + port, true)
    return true
  }
  if (port && (await reuse())) return

  const { child, stopping } = startServer(port)
  let ready = false,
    busy = false
  const output = createInterface({ input: child.stdout })
  output.on('line', (line) => {
    if (line === 'SPS_BUSY') busy = true
    const m = /^SPS_READY (http:\/\/127\.0\.0\.1:\d{1,5})\/?$/.exec(line.trim())
    if (!m || ready || stopping()) return
    ready = true
    void show(
      m[1],
      false,
      () => !stopping() && child.exitCode === null && child.signalCode === null,
    )
  })
  const code = await new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('无法启动 SPS 本机后端。')))
    child.once('close', resolve)
  })
  if (stopping()) return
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

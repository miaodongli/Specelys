// Windows: node.exe tests/chat-picker-browser.mjs [--installed]
// Use the same SPS_PLAYWRIGHT/Chrome and Ubuntu checkout as browser-acceptance.
// Only delay the first refresh response. The picker, list, cache and preference
// store are the actual SPS code. No login or model request is allowed.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const artifacts = join(root, '.sps-test')
const installed = process.argv.includes('--installed')
const target = 'gpt-fixture-reasoning'
const choices = [
  {
    id: 'gpt-fixture-balanced',
    name: 'GPT Fixture Balanced',
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    isDefault: true,
  },
  {
    id: target,
    name: 'GPT Fixture Reasoning',
    efforts: ['low', 'high', 'xhigh', 'max'],
    defaultEffort: 'low',
  },
  {
    id: 'gpt-fixture-fixed',
    name: 'GPT Fixture Fixed',
    efforts: [],
  },
  {
    id: 'gpt-fixture-unspecified',
    name: 'GPT Fixture Unspecified',
    efforts: ['low', 'high'],
  },
  {
    id: 'gpt-fixture-all',
    name: 'GPT Fixture All',
    efforts: ['high', 'none', 'medium', 'xhigh', 'low', 'max', 'ultra', 'minimal'],
    defaultEffort: 'medium',
  },
]

async function fixture() {
  assert.equal(process.platform, 'linux')
  const entry = realpathSync(installed ? process.env.SPS_CLI : join(root, 'bin/sps.mjs'))
  const binary = dirname(entry)
  const version = JSON.parse(readFileSync(join(binary, '../package.json'), 'utf8')).version
  const connections = join(binary, '../agent/connections.mjs')
  assert(readFileSync(join(binary, 'sps-server')).includes('SPS_TEST_RESPONSES_URL'))
  assert.match(
    readFileSync(connections, 'utf8'),
    /async function chatModels\(\)\s*\{\s*if \(process.env.SPS_TEST_RESPONSES_URL !== undefined\) throw/,
  )
  const home = mkdtempSync(join(artifacts, 'picker-home-'))
  process.env.HOME = home
  process.umask(0o077)
  const sink = createServer((_, res) => res.writeHead(403).end())
  let attempts = 0
  sink.on('connection', () => attempts++)
  const commands = createInterface({ input: process.stdin })
  let app
  const stop = () => app?.kill('SIGTERM')
  commands.once('close', stop)
  const timer = setTimeout(stop, 60000)
  try {
    sink.listen(0, '127.0.0.1')
    await once(sink, 'listening')
    process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:' + sink.address().port
    const auth = join(home, '.specelys/chatgpt/auth.json')
    const cache = join(home, '.specelys/connections/codex.json')
    mkdirSync(dirname(auth), { recursive: true })
    mkdirSync(dirname(cache))
    writeFileSync(auth, '{}', { flag: 'wx' })
    const { credentialId } = await import(pathToFileURL(connections))
    const id = await credentialId('codex')
    assert.ok(id)
    // Deliberately expired: the real list must render immediately and refresh in parallel.
    writeFileSync(
      cache,
      JSON.stringify({
        provider: 'codex',
        id,
        models: choices,
        updatedAt: Date.now() - 360000,
      }),
      { flag: 'wx' },
    )
    commands.on('line', (line) => {
      if (line !== 'drop-cache') return stop()
      unlinkSync(cache)
      console.log(JSON.stringify({ removed: true }))
    })
    app = spawn(process.execPath, [entry, 'web', '--no-open'], {
      cwd: home,
      stdio: ['ignore', 'pipe', 'inherit'],
      env: {
        PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        HOME: home,
        LANG: 'C.UTF-8',
        SPS_PORT: '0',
        SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL,
      },
    })
    const closed = once(app, 'close')
    for await (const line of createInterface({ input: app.stdout })) {
      const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0]
      if (url) console.log(JSON.stringify({ url, version }))
    }
    assert.equal((await closed)[0], 0)
    assert.equal(attempts, 0, 'no provider request should occur')
  } finally {
    clearTimeout(timer)
    stop()
    commands.close()
    process.stdin.destroy()
    sink.closeAllConnections()
    sink.close()
    assert.equal(realpathSync(home), home)
    assert.equal(dirname(home), realpathSync(artifacts))
    assert(home.startsWith(join(artifacts, 'picker-home-')))
    rmSync(home, { recursive: true })
  }
}

async function desktop() {
  const { chromium } = createRequire(import.meta.url)(process.env.SPS_PLAYWRIGHT || 'playwright')
  const wsl = ['--distribution', 'Ubuntu', '--cd']
  const cwd = execFileSync('wsl.exe', [...wsl, '/', '--exec', 'wslpath', '-u', root], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
  // Resolve only the Linux executables before discarding the entire environment.
  const test = spawn(
    'wsl.exe',
    [
      ...wsl,
      cwd,
      '--exec',
      '/bin/bash',
      '--noprofile',
      '--norc',
      '-c',
      'exec /usr/bin/env -i SPS_CLI="${1:-$HOME/.local/bin/sps}" "$HOME/.local/bin/node" ' +
        'tests/chat-picker-browser.mjs --fixture' +
        (installed ? ' --installed' : ''),
      'sps',
      process.env.SPS_CLI || '',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true },
  )
  const exited = once(test, 'exit')
  const lines = createInterface({ input: test.stdout })
  const next = async () => {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => {
        throw Error('SPS picker fixture exited early')
      }),
    ])
    return JSON.parse(line)
  }
  const name = installed ? 'installed' : 'dev'
  const issues = []
  let browser, release, waiting
  const hold = new Promise((resolve) => {
    release = resolve
  })
  const intercepted = new Promise((resolve) => {
    waiting = resolve
  })
  try {
    const { url, version } = await next()
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    assert.notEqual(new URL(url).port, '6060')
    browser = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: [
        '--disable-background-networking',
        '--disable-sync',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    })
    const page = await browser.newPage({
      viewport: { width: 1366, height: 860 },
      serviceWorkers: 'block',
    })
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => issues.push(error.message))
    const connections = url + 'api/agent/connections'
    const library = url + 'api/library'
    let refreshCount = 0,
      paused = false,
      refreshDelayMs = 0
    await page.route('**/*', async (route) => {
      const req = route.request()
      if (req.url().startsWith(url)) {
        if (req.method() === 'GET') return route.continue()
        const body = req.postDataJSON()
        if (req.url() === library && ['index', 'preference'].includes(body.action))
          return route.continue()
        if (req.url() === library && body.action === 'permissions') {
          // Even an empty workspace now reads its effective preference. Keep
          // the model picker unable to grant, revoke or change any scope.
          assert.equal(req.method(), 'POST')
          assert.deepEqual(body, { action: 'permissions', op: 'view', projectId: '' })
          return route.continue()
        }
        if (req.url() === connections && body.action === 'list') return route.continue()
        if (req.url() === connections && body.action === 'refresh' && body.provider === 'codex') {
          if (++refreshCount > 1) return route.continue()
          const response = await route.fetch({ maxRedirects: 0 })
          const start = performance.now()
          paused = true
          waiting()
          await Promise.all([hold, delay(3000)])
          refreshDelayMs = Math.round(performance.now() - start)
          paused = false
          return route.fulfill({ response })
        }
      }
      issues.push('Unexpected request blocked')
      await route.abort()
    })
    const screens = process.env.SPS_SCREENSHOTS
      ? execFileSync(
          'wsl.exe',
          [...wsl, '/', '--exec', 'wslpath', '-w', process.env.SPS_SCREENSHOTS],
          { encoding: 'utf8', windowsHide: true },
        ).trim()
      : artifacts
    mkdirSync(screens, { recursive: true })
    const screen = (step) =>
      page.screenshot({ path: join(screens, name + '-chat-picker-' + step + '.png') })
    const button = (label) => page.getByRole('button', { name: label, exact: true })
    const composer = page.locator('.home .composer')
    const picker = composer.getByRole('button', { name: '选择模型', exact: true })
    const dial = picker
    const menu = page.getByRole('dialog', { name: '选择模型' })
    const slider = page.getByRole('slider', { name: '推理强度' })
    const waitRequest = (endpoint, action, check = () => true) =>
      page.waitForResponse((r) => {
        if (r.url() !== endpoint || r.status() !== 200) return false
        const body = r.request().postDataJSON()
        return body.action === action && check(body)
      })
    const saved = (effort) =>
      waitRequest(
        library,
        'preference',
        ({ preference: p }) =>
          p.provider === 'codex' &&
          p.model === target &&
          p.tuning?.find((m) => m.model === target)?.effort === effort,
      )
    async function open(source) {
      const listed = waitRequest(connections, 'list')
      for (let i = 0; ; i++) {
        try {
          await page.goto(url)
          break
        } catch (e) {
          if (!e.message.includes('ERR_CONNECTION_REFUSED') || i >= 10) throw e
          await delay(200)
        }
      }
      const data = await (await listed).json()
      assert.equal(data.connections.length, 1)
      assert.equal(data.connections[0].source, source)
      await picker.waitFor()
      await composer.getByRole('textbox', { name: '给 Agent 发送消息' }).waitFor()
      assert.equal(await page.locator('.home .shortcuts, .canvas:visible, .thread-item').count(), 0)
    }

    const refreshed = waitRequest(connections, 'refresh')
    await open('cache')
    await Promise.race([
      intercepted,
      delay(5000, null, { ref: false }).then(() => {
        throw Error('No background refresh')
      }),
    ])
    assert.equal(await picker.getAttribute('data-provider'), 'codex')
    assert.equal(await dial.locator('.reason-value').innerText(), 'medium')
    const start = performance.now()
    await picker.click()
    const showList = () => menu.getByRole('button', { name: 'ChatGPT', exact: true }).click()
    assert.equal(await menu.locator('.provider-option').count(), 1)
    assert.equal(await menu.locator('.model-option').count(), 0)
    await slider.waitFor()
    const openMs = Math.round(performance.now() - start)
    assert.ok(paused && openMs < 1500, 'the menu must open independently of refresh')
    const levels = () => menu.locator('.effort-steps button').allTextContents()
    assert.deepEqual(await levels(), ['low', 'medium', 'high'])
    assert.equal(await slider.getAttribute('max'), '2')
    await showList()
    await menu.getByText('正在更新').waitFor()
    assert.equal(await menu.locator('.model-option').count(), 6)
    await screen('cached')
    await menu.getByRole('button', { name: '返回供应商' }).click()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('aria-expanded'), 'false')
    await picker.click()
    await showList()
    await menu.getByRole('searchbox').fill('reasoning')
    assert.equal(await menu.locator('.model-option').count(), 1)
    await Promise.all([saved('max'), menu.locator('[data-model="' + target + '"]').click()])
    assert.equal(await slider.getAttribute('aria-valuetext'), 'max')
    assert.equal(await slider.getAttribute('max'), '3')
    await Promise.all([saved('low'), slider.press('Home')])
    await Promise.all([saved('max'), slider.press('End')])
    assert.equal(await slider.getAttribute('aria-valuetext'), 'max')
    assert.ok(paused)
    assert.deepEqual(await levels(), ['low', 'high', 'xhigh', 'max'])
    await screen('effort')
    await showList()
    await menu.locator('[data-model="gpt-fixture-fixed"]').click()
    await menu.locator('.provider-option[aria-current]').waitFor()
    assert.equal(await menu.locator('.reasoning').count(), 0)
    assert.equal(await slider.count(), 0)
    assert.equal(await dial.locator('.reason-value').count(), 0)
    await screen('fixed')
    await showList()
    await menu.locator('[data-model="gpt-fixture-unspecified"]').click()
    assert.deepEqual(await levels(), ['low', 'high'])
    assert.equal(await slider.count(), 0)
    await menu.locator('.effort-steps').getByText('high', { exact: true }).click()
    assert.equal(await slider.getAttribute('aria-valuetext'), 'high')
    await button('恢复默认').click()
    assert.equal(await slider.count(), 0)
    await showList()
    await menu.locator('[data-model="gpt-fixture-all"]').click()
    assert.deepEqual(await levels(), ['none', 'low', 'medium', 'high', 'xhigh', 'max'])
    assert.equal(await slider.getAttribute('max'), '5')
    await slider.press('End')
    await showList()
    await menu.locator('[data-model="gpt-fixture-balanced"]').click()
    assert.deepEqual(await levels(), ['low', 'medium', 'high'])
    assert.equal(await slider.getAttribute('aria-valuetext'), 'high')
    await slider.press('ArrowLeft')
    await showList()
    await Promise.all([saved('max'), menu.locator('[data-model="' + target + '"]').click()])
    assert.equal(await slider.getAttribute('aria-valuetext'), 'max')
    await page.keyboard.press('Escape')
    await slider.waitFor({ state: 'hidden' })
    release()
    await refreshed
    assert.ok(refreshDelayMs >= 2900)
    await picker.click()
    await showList()
    await menu.getByText('本机缓存').waitFor()
    await page
      .getByRole('textbox', { name: '给 Agent 发送消息' })
      .click({ position: { x: 20, y: 8 } })
    await menu.waitFor({ state: 'hidden' })

    await open('cache')
    assert.equal(await picker.getAttribute('data-model'), target)
    assert.equal(await dial.locator('.reason-value').innerText(), 'max')
    await dial.click()
    assert.equal(await slider.getAttribute('aria-valuetext'), 'max')
    await screen('restored')
    await Promise.all([saved(undefined), button('恢复默认').click()])
    assert.equal(await slider.getAttribute('aria-valuetext'), 'low')
    await page.keyboard.press('Escape')
    const removed = next()
    test.stdin.write('drop-cache\n')
    assert.equal((await removed).removed, true)
    await open('bundled')
    await picker.click()
    await showList()
    await menu.getByText('内置候选 · 以账号权限为准').waitFor()
    assert.equal(await menu.locator('[data-model="' + target + '"]').count(), 0)
    const bundled = await menu.locator('.model-option').count()
    assert.ok(bundled > 1)
    await screen('bundled')
    await menu.getByRole('button', { name: '关闭模型菜单' }).click()
    await menu.waitFor({ state: 'hidden' })
    assert.equal(await picker.getAttribute('aria-expanded'), 'false')
    for (const width of [1440, 980]) {
      await page.setViewportSize({ width, height: 860 })
      await button('折叠侧栏').click()
      assert(!(await page.locator('.rail .library').isVisible()))
      const expand = button('展开侧栏')
      await expand.waitFor()
      assert((await expand.boundingBox()).y < 70)
      await expand.click()
      await page.locator('.rail .library').waitFor()
      await button('折叠侧栏').waitFor()
    }
    await page.setViewportSize({ width: 390, height: 844 })
    for (const scene of ['home', 'work']) {
      if (scene === 'work') await button('工作台').click()
      await button('项目与历史').click()
      const dialog = page.getByRole('dialog', { name: '项目与历史' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: '关闭' }).click()
    }
    assert.deepEqual(issues, [])
    console.log(
      JSON.stringify({
        name,
        version,
        openMs,
        refreshDelayMs,
        bundled,
        refreshCount,
        restored: 'max',
        reset: 'low',
        externalRequests: 0,
        inferenceCalls: 0,
      }),
    )
  } finally {
    release()
    await browser?.close()
    test.stdin.end('stop\n')
    const [code] = await exited
    assert.equal(code, 0)
  }
}

mkdirSync(artifacts, { recursive: true })
if (process.argv.includes('--fixture')) await fixture()
else await desktop()

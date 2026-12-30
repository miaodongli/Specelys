import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const wsl = (...args) =>
  execFileSync('wsl.exe', ['--distribution', 'Ubuntu', '--cd', '~', '--exec', ...args], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
const useWsl = process.platform === 'win32' && process.env.SPS_NATIVE !== '1'
export const local = (p) => (!useWsl ? p : wsl('wslpath', '-w', p))
const { chromium } = createRequire(import.meta.url)(process.env.SPS_PLAYWRIGHT || 'playwright')
export const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
export const tool = (name, args, hold) => ({ name, args, hold })
export const call = (plugin, operation, params = {}, extras = {}) =>
  tool('plugin_call', { plugin, operation, params, ...extras })
export const discover = (plugin, operation) => tool('plugin_discover', { plugin, operation })
export async function run(check) {
  const base = useWsl ? wsl('wslpath', '-u', root) : root
  const entry =
    process.env.SPS_CLI ||
    (!useWsl && process.argv.includes('--installed')
      ? assert.fail('请指定 SPS_CLI')
      : process.argv.includes('--installed')
        ? wsl('bash', '-lc', 'command -v sps')
        : base + '/bin/sps.mjs')
  const cli = spawn(
    useWsl ? 'wsl.exe' : process.execPath,
    [
      ...(useWsl
        ? [
            '--distribution',
            'Ubuntu',
            '--cd',
            base,
            '--exec',
            'bash',
            '-lc',
            'exec node tests/browser-fixture.mjs "$@"',
            'sps',
          ]
        : [join(base, 'tests/browser-fixture.mjs')]),
      entry,
      process.env.SPS_CATALOG || '',
      process.env.SPS_CHECK_PORT || '0',
      process.env.SPS_TEST_LIBRARY || '',
      ...(process.env.SPS_LONG_IDLE === '1' ? ['--long-idle'] : []),
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const ended = once(cli, 'exit')
  const send = (obj) => cli.stdin.write(JSON.stringify(obj) + '\n')
  const events = [],
    models = [],
    issues = [],
    network = []
  createInterface({ input: cli.stdout }).on('line', (line) => {
    const e = JSON.parse(line)
    if (e.type === 'model') models.push(e)
    else if (e.type === 'failure') issues.push(e.error)
    else events.push(e)
  })
  async function wait(type, time = 30000) {
    const end = Date.now() + time
    while (Date.now() < end) {
      if (issues.length) throw Error(issues.join('\n'))
      const ix = events.findIndex((e) => e.type === type)
      if (ix !== -1) return events.splice(ix, 1)[0]
      if (cli.exitCode !== null) throw Error('测试进程已结束')
      await delay(35)
    }
    throw Error('超时 ' + type)
  }
  let browser, page, dir
  try {
    let info = await wait('ready')
    console.log('SPS', info.version, entry, info.url, info.home)
    dir = process.env.SPS_SCREENSHOTS
      ? local(process.env.SPS_SCREENSHOTS)
      : join(local(info.home), 'screens')
    mkdirSync(dir, { recursive: true })
    let ctx
    const launch = async () => {
      browser = await chromium.launch({
        ...(process.env.SPS_CHROMIUM === '1' ? {} : { channel: 'chrome' }),
        headless: true,
        args: ['--disable-background-networking'],
      })
      ctx = await browser.newContext({
        acceptDownloads: true,
        viewport: { width: 1550, height: 960 },
        locale: 'zh-CN',
      })
      ctx.on('page', (p) => {
        p.setDefaultTimeout(18000)
        p.on('pageerror', (e) => {
          console.error('Page error', e.message)
          issues.push(e.message)
        })
        p.on('console', (m) => {
          if (m.type() === 'error') console.error('Chrome', m.text().slice(0, 240))
        })
      })
      ctx.on('requestfailed', (r) => {
        if (r.failure()?.errorText !== 'net::ERR_ABORTED')
          console.log('failed', r.url(), r.failure())
      })
      ctx.on('response', (r) => {
        const u = new URL(r.url())
        if (u.pathname.startsWith('/api/')) network.push([Date.now(), u.pathname, r.status()])
      })

      console.log('Chrome', browser.version())
    }
    await launch()
    const visit = async (p, hash = '') => {
      const attempts = process.env.SPS_CHECK_PORT === 'default' ? 1 : 5
      for (let i = 0; i < attempts; i++) {
        try {
          await p.goto(info.url + hash)
          break
        } catch (e) {
          if (i + 1 === attempts || !String(e).includes('ERR_CONNECTION_REFUSED')) throw e
          await delay(350)
        }
      }
      await p.locator('.home .composer').waitFor()
      await button(p, '设置').waitFor()
      // A newly navigated window renders controls before its library and
      // selected project arrive. Exercise the real, enabled navigation.
      await p.getByRole('button', { name: '设置', exact: true, disabled: false }).waitFor()
    }
    page = await ctx.newPage()
    await visit(page)
    const btn = (name) => button(page, name)
    const shot = async (name, p = page) => {
      await p.evaluate(() => document.fonts.ready)
      await p.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
    }
    const connect = async (provider = 'DeepSeek API') => {
      await btn('设置').click()
      await btn('模型').click()
      await btn('添加供应商').click()
      await page.getByRole('searchbox', { name: '搜索供应商' }).fill(provider)
      await btn(provider).click()
      await page.getByLabel('API 密钥', { exact: true }).fill('sps-local-fixture')
      await btn('保存并使用').click()
      await page
        .locator('[data-service][data-connected="true"]')
        .filter({ hasText: provider })
        .getByRole('button', { name: '更换并使用' })
        .waitFor()
      await btn('关闭').click()
    }
    const project = async (path = info.project) => {
      await btn('添加项目').click()
      await page.getByPlaceholder(/粘贴.*路径/).fill(path)
      await btn('使用此文件夹').click()
      await page.locator('.project-link[aria-label^="项目菜单 "]').waitFor()
    }
    const submit = async (text, steps, nowait = false) => {
      send({ queue: steps })
      await wait('queued')
      await page.getByRole('textbox', { name: '给 Agent 发送消息' }).fill(text)
      await btn('发送').click()
      if (!nowait) {
        await page
          .locator('.msg.agent')
          .filter({ hasText: steps.at(-1).text })
          .last()
          .waitFor({ timeout: 65000 })
        await btn('发送').waitFor()
      }
    }
    const restart = async (
      hash = '',
      { newBrowser = false, yesterday = false, crashServer = false } = {},
    ) => {
      if (newBrowser) await browser.close()
      else await page.goto('about:blank')
      send({ restart: true, yesterday, crashServer })
      if (crashServer) await wait('crashed')
      info = await wait('ready')
      if (newBrowser) {
        await launch()
        page = await ctx.newPage()
      }
      await visit(page, hash)
      return { page, ctx, info }
    }
    await check({
      page,
      ctx,
      info,
      dir,
      project,
      connect,
      btn,
      shot,
      submit,
      restart,
      models,
      wait,
      send,
      network,
      visit,
    })
    assert.deepEqual(issues, [])
    console.log('PASS', models.length, 'model responses, screenshots', dir)
  } catch (e) {
    if (page && !page.isClosed()) {
      console.error((await page.locator('body').innerText()).slice(-700))
      await page.screenshot({ path: join(dir, 'failure.png') }).catch(() => {})
      for (const [index, other] of page.context().pages().entries()) {
        if (other !== page && !other.isClosed() && other.url().startsWith('http://127.0.0.1:'))
          await other
            .screenshot({ path: join(dir, 'failure-other-' + index + '.png') })
            .catch(() => {})
      }
    }
    throw e
  } finally {
    if (dir)
      writeFileSync(join(dir, 'browser.json'), JSON.stringify({ network, models, issues }, null, 2))
    await browser?.close()
    if (cli.exitCode === null) {
      send({ stop: true })
      cli.stdin.end()
    }
    await ended
  }
}

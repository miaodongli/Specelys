// Only synthetic archives and projects. Keep browser and Agent transactions
// separate so a shared UI state cannot masquerade as a fresh installation.
import { run, button, tool, call, discover, local } from '../browser-driver.mjs'
import { join } from 'node:path'
import { readFileSync, copyFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const packages = process.env.SPS_TEST_PLUGINS
assert(packages)
const file = (name) => join(packages, name + '.tar.gz')
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
await run(async ({ page, ctx, btn, project, info, connect, submit, models, visit, shot }) => {
  const hub = () => page.locator('main.wb-home')
  const registry = () =>
    page.evaluate(
      async () =>
        (await (await fetch('/api/plugins', { headers: { 'X-SPS': 'workbench' } })).json()).plugins,
    )
  const installed = async (id) => (await registry()).find((p) => p.id === id && p.installed)
  const waitState = async (id, version, enabled) => {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      const p = await installed(id)
      if (version ? p?.installedVersion === version && p?.enabled === enabled : !p) {
        await page.locator('.mp-progress').waitFor({ state: 'detached' })
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.fail('未达到预期安装状态 ' + id + ' ' + version + ' ' + enabled)
  }
  const upload = async (name, update = false) => {
    const path = file(name)
    await page.getByLabel('选择离线包').setInputFiles(path)
    const dialog = page.getByRole('dialog', { name: update ? '确认更新' : '检查插件' })
    await dialog.waitFor()
    assert.equal(await dialog.locator('code').textContent(), digest(path))
    await button(dialog, update ? '确认更新' : '安装并启用').click()
    await dialog.waitFor({ state: 'detached' })
  }
  await btn('插件').click()
  assert.deepEqual(await registry(), [])
  await upload('counter-1.0.0')
  await waitState('counter', '1.0.0', true)
  await btn('Counter Lab').click()
  await btn('停用').click()
  await waitState('counter', '1.0.0', false)
  await btn('返回插件市场').click()
  const first = await installed('counter')
  await upload('counter-1.1.0', true)
  await waitState('counter', '1.1.0', false)
  const second = await installed('counter')
  assert.notEqual(second.generation, first.generation)
  const failure = await page.evaluate(async ({ generation, digest }) => {
    const res = await fetch(
      '/api/plugins/import?' + new URLSearchParams({ generation, digest, plugin: 'counter' }),
      { method: 'POST', headers: { 'X-SPS': 'workbench' }, body: 'invalid-archive' },
    )
    return res.status
  }, second)
  assert.equal(failure, 409)
  assert.equal((await installed('counter')).generation, second.generation)
  await btn('Counter Lab').click()
  await btn('启用').click()
  await waitState('counter', '1.1.0', true)
  await btn('卸载').click()
  await btn('确认卸载').click()
  await waitState('counter')
  await btn('导入离线包').waitFor()
  await upload('counter-1.1.0')
  await waitState('counter', '1.1.0', true)
  await btn('工作台').click()
  await button(hub(), 'Counter Lab').click()
  const counter = page.frameLocator('iframe[title="Counter Lab 工作台"]:visible')
  await button(counter, '加一').click()
  await counter.locator('output').filter({ hasText: /^1$/ }).waitFor()
  await button(counter, '求和').click()
  await counter.locator('output').filter({ hasText: '42' }).waitFor()
  await shot('01-independent-compute')
  const testRoot =
    process.platform === 'win32'
      ? join(info.home, '.specelys', 'tmp')
      : join(info.home, 'test-temp')
  const jobs = () => readdirSync(testRoot).filter((x) => x.startsWith('sps-plugin-'))
  const until = async (check) => {
    const end = Date.now() + 15000
    do {
      if (check()) return
      await new Promise((r) => setTimeout(r, 60))
    } while (Date.now() < end)
    assert.fail('原生任务未启动或取消后未回收')
  }
  await until(() => jobs().length === 0)
  await button(counter, '慢任务').click()
  const started = () => join(testRoot, jobs()[0] || 'none', 'job', 'slow-started')
  await until(() => existsSync(started()) && readFileSync(started(), 'ascii').length > 0)
  const pid = Number(readFileSync(started(), 'ascii'))
  assert(Number.isSafeInteger(pid) && pid > 0)
  // Linux reports a PID in the worker namespace. Other systems use host PIDs.
  if (process.platform !== 'linux') process.kill(pid, 0)
  const active = await installed('counter')
  const candidate = file('counter-1.2.0')
  const response = await page.request.post(
    info.url +
      'api/plugins/import?' +
      new URLSearchParams({
        generation: active.generation,
        plugin: 'counter',
        digest: digest(candidate),
      }),
    {
      headers: {
        'X-SPS': 'workbench',
        Origin: new URL(info.url).origin,
        'Content-Type': 'application/gzip',
      },
      data: readFileSync(candidate),
    },
  )
  assert.equal(response.status(), 409)
  assert.equal((await installed('counter')).generation, active.generation)
  await btn('关闭工作台').click()
  await btn('停止计算').click()
  await until(() => jobs().length === 0)
  if (process.platform !== 'linux') assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  console.log('Busy package replacement denied, slow worker canceled and private lease reclaimed')
  await page.getByRole('heading', { name: '独立开始' }).waitFor()
  await btn('回到对话').click()
  // Give the Agent a single, explicitly quoted archive next to a decoy.
  const incoming = join(local(info.home), 'offline packages')
  mkdirSync(incoming)
  copyFileSync(file('arrows-1.0.0'), join(incoming, 'arrows-1.0.0.tar.gz'))
  copyFileSync(file('counter-1.2.0'), join(incoming, 'counter-1.2.0.tar.gz'))
  const source =
    info.home +
    (info.home.includes('\\')
      ? '\\offline packages\\arrows-1.0.0.tar.gz'
      : '/offline packages/arrows-1.0.0.tar.gz')
  await project()
  await connect('OpenAI API')
  const search = tool('plugin_search', { source: '@source' })
  const text = '只检查并安装 “' + source + '”，画一支箭头。'
  const prompt = page.getByRole('group', { name: '待审批' })
  await submit(text, [search, { text: '已取消访问。' }], true)
  await prompt.getByText('检查外部插件来源').waitFor()
  await btn('拒绝').click()
  await page.locator('.msg.agent').filter({ hasText: '已取消访问。' }).waitFor()
  assert.equal(await installed('arrows'), undefined)
  assert.equal(JSON.parse(models.at(-1).receipt).code, 'permission_denied')
  await submit(
    text,
    [
      search,
      tool('plugin_inspect', { candidate: '@candidate' }),
      tool('plugin_install', { candidate: '@candidate' }),
      discover('arrows'),
      call('arrows', 'add', { from: [25, 50], to: [125, 90] }),
      { text: '已添加箭头。' },
    ],
    true,
  )
  await prompt.getByText('检查外部插件来源').waitFor()
  await btn('允许一次').click()
  await prompt.getByText('安装并启用插件').waitFor()
  await btn('安装并启用').click()
  await page.locator('.msg.agent').filter({ hasText: '已添加箭头。' }).waitFor()
  assert.equal(JSON.parse(models[3].receipt).items.length, 1)
  assert(!JSON.stringify(models).includes('counter-1.2.0'))
  assert(!JSON.stringify(models).includes(info.home))
  await waitState('arrows', '1.0.0', true)
  const arrows = page.frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
  const arrow = arrows.locator('g[data-id="1"]')
  await arrow.waitFor()
  const from = () => arrow.getAttribute('data-from')
  assert.equal(await from(), '25,50')
  await button(arrows, '反转方向').click()
  await arrows.locator('g[data-from="125,90"]').waitFor()
  await submit('恢复选中箭头的方向。', [call('arrows', 'reverse', {}), { text: '方向已恢复。' }])
  assert.equal(await from(), '25,50')
  await page
    .locator('.draft-status')
    .filter({ hasText: /本机草稿|已恢复/ })
    .waitFor()
  page.on('dialog', async (d) => {
    assert.equal(d.type(), 'beforeunload')
    await d.accept()
  })
  await page.reload()
  await arrow.waitFor()
  assert.equal(await from(), '25,50')
  const other = await ctx.newPage()
  await visit(other)
  await button(other, '工作台').click()
  await button(other, '恢复草稿 lab · Arrow Lab').click()
  await other
    .getByText(/其他窗口|原窗口|正在编辑/)
    .first()
    .waitFor()
  assert.equal(await other.locator('iframe[title="Arrow Lab 工作台"]').count(), 0)
  await other.close()
  await button(arrows, '保存工程').click()
  const save = page.getByRole('dialog', { name: '保存工程' })
  const filename = '中文 工程.arrows.json'
  await save.getByLabel('文件名或相对路径').fill(filename)
  await button(save, '确认写入').click()
  await save.waitFor({ state: 'detached' })
  await page.getByLabel('未保存', { exact: true }).waitFor({ state: 'detached' })
  const content = JSON.parse(readFileSync(join(local(info.project), filename)))
  assert.deepEqual(content.arrows[0].from, [25, 50])
  await shot('02-authorized-save')
  console.log(
    'Verified manual/agent install, opt-in update, disabled state, uninstall, independent and project workbenches, native compute, denied grant, shared editing, draft recovery, tab exclusion and save',
  )
})

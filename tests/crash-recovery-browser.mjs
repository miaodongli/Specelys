// Disposable Chrome renderer and child service only. No pagehide or clean
// server shutdown is required for a *committed* edit to remain recoverable.
import { run, button, local, call } from './browser-driver.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await run(async ({ page, ctx, btn, submit, restart, models, project, info, shot, connect }) => {
  await project()
  await connect('OpenAI API')
  await btn('插件').click()
  await btn('GhostPen').click()
  await btn('安装').click()
  await btn('安装并启用').click()
  await btn('打开工作台').waitFor()
  await btn('工作台').click()
  await btn('打开项目工作台 lab').click()
  await btn('GhostPen').click()
  await btn('展开 Agent').click()
  const frame = (p) => p.frameLocator('iframe[title="GhostPen 工作台"]:visible')
  const count = (p) => frame(p).locator('svg.canvas g[data-arrow]')
  await submit('这次只画一条横向箭头，等我再加一条。', [
    call('ghostpen', 'new', {
      ops: [{ op: 'arrow.create', kind: 'reaction', from: [-3, 0], to: [2, 0] }],
    }),
    { text: '已完成横向箭头。BEFORE_CRASH_191' },
  ])
  await count(page).first().waitFor()
  const hash = new URL(page.url()).hash
  const changed = async () =>
    page
      .locator('.draft-status')
      .filter({ hasText: /本机草稿/ })
      .waitFor()
  await changed()
  const ready = page.waitForResponse((r) => r.url().endsWith('/api/drafts/put') && r.ok())
  await button(frame(page), '反应箭头').click()
  const box = await frame(page).locator('svg.canvas').first().boundingBox()
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x - 60, y + 97)
  await page.mouse.down()
  await page.mouse.move(x + 105, y + 112, { steps: 8 })
  await page.mouse.up()
  await count(page).nth(1).waitFor()
  await ready
  await changed()
  await shot('01-human-and-agent')
  const target = await ctx.newCDPSession(page)
  const crashed = page.waitForEvent('crash')
  void target.send('Page.crash').catch(() => {})
  await crashed
  const b = await restart(hash, { newBrowser: true, crashServer: true })
  assert.notEqual(b.info.pid, info.pid)
  await b.page.getByText(/BEFORE_CRASH_191/).waitFor()
  assert.equal(await b.page.locator('iframe').count(), 0)
  await submit('复核上一次任务，只讨论。', [{ text: '已接续上次任务。' }])
  const data = JSON.parse(
    readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
  )
  const input = JSON.stringify(data.input)
  assert.equal(input.split('BEFORE_CRASH_191').length - 1, 1)
  assert.doesNotMatch(input, /arrow\.create|function_call|documentKey|\.blob/)
  const current = JSON.parse(
    data.input
      .filter((x) => x.role === 'user')
      .at(-1)
      .content.at(-1).text,
  )
  assert.equal(current.context.task.lastSuccess.validity, 'unavailable')
  assert.equal(current.workbench.plugins.find((x) => x.id === 'ghostpen').current, undefined)
  await btn('工作台').click()
  await btn('恢复草稿 lab · GhostPen').click()
  await count(b.page).nth(1).waitFor()
  assert.equal(await count(b.page).count(), 2)
  await b.page.getByLabel('未保存', { exact: true }).waitFor()
  await shot('02-recovered')
  assert.equal(models.length, 3)
  console.log(
    'isolated renderer crashed and child server killed. One prior reply, no auto-open, two editable native arrows after recovery',
  )
})

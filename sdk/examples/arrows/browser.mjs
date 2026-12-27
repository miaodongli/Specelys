import assert from 'node:assert/strict'
import { run, local, call, discover, button } from '../../../tests/browser-driver.mjs'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const pkg =
  process.env.SPS_ARROW_ARCHIVE ||
  fileURLToPath(new URL('./dist/arrows-1.0.0.tar.gz', import.meta.url))
await run(async ({ page, info, btn, shot, project, connect, submit, models, ctx, visit }) => {
  await project()
  await connect()
  const base = local(info.project)
  const before = readdirSync(base)
  await submit('只检查当前已启用的插件。', [discover(), { text: '准备完成。' }])
  assert.deepEqual(JSON.parse(models.at(-1).receipt).data, [])
  await btn('插件').click()
  page.once('dialog', (d) => d.accept())
  await page.getByLabel('选择离线包').setInputFiles(pkg)
  await btn('Arrow Lab').click()
  await btn('打开工作台').click()
  const frame = page.frameLocator('iframe[title="Arrow Lab 工作台"]')
  const svg = frame.locator('svg')
  await svg.waitFor()
  const line = async (x, y, a, b) => {
    const bounds = await svg.boundingBox()
    const scale = Math.min(bounds.width / 900, bounds.height / 560)
    const move = (u, v, steps = 1) =>
      page.mouse.move(
        bounds.x + bounds.width / 2 + (u - 450) * scale,
        bounds.y + bounds.height / 2 + (v - 280) * scale,
        { steps },
      )
    await move(x, y)
    await page.mouse.down()
    await move(a, b, 10)
    await page.mouse.up()
  }
  const arrows = () =>
    svg
      .locator('g[data-id]')
      .evaluateAll((els) => els.map((el) => [el.dataset.id, el.dataset.from, el.dataset.to]))
  await line(100, 175, 510, 130)
  await frame.locator('#status').filter({ hasText: '选中 1' }).waitFor()
  await line(290, 410, 770, 320)
  await frame.locator('#status').filter({ hasText: '选中 2' }).waitFor()
  await line(305, 153, 410, 200)
  await frame.locator('output').filter({ hasText: '已移动 #1' }).waitFor()
  const a = await arrows()
  assert.equal(a.length, 2)
  assert.notEqual(a[0][1], '100,175')
  await shot('04-before')
  const sub = page.frames().find((f) => f.url().includes('extensions'))
  assert.equal(
    await sub.evaluate(() => {
      try {
        void parent.document.body
        return false
      } catch {
        return true
      }
    }),
    true,
  )
  await submit('反转我选中的那支箭头，保留位置。', [
    discover('arrows', 'reverse'),
    call('arrows', 'reverse', { target: 'selected' }),
    { text: '已反转选中的箭头。' },
  ])
  const r = JSON.parse(models.at(-1).receipt)
  console.log('Before', a, 'after', await arrows(), 'receipt', r)
  assert(r.ok)
  assert.equal(r.data, undefined)
  assert.deepEqual(await arrows(), [[a[0][0], a[0][2], a[0][1]], a[1]])
  await shot('05-after')
  const later = await arrows()
  await page.locator('.talk').getByRole('button', { name: '新对话' }).click()
  await page.locator('.talk .msg.agent').waitFor({ state: 'hidden' })
  assert.deepEqual(await arrows(), later)
  await submit('读取当前选区。', [call('arrows', 'read'), { text: '已核对画布选区。' }])
  assert.equal(JSON.parse(models.at(-1).receipt).data.selected, 1)
  assert.deepEqual(readdirSync(base), before)
  const other = await ctx.newPage()
  await visit(other)
  await button(other, '工作台').click()
  await button(other, 'Arrow Lab').click()
  await other.getByText(/其他窗口正在使用/).waitFor()
  await other.close()
  await btn('插件').click()
  await btn('Arrow Lab').click()
  await btn('卸载').click()
  await btn('确认卸载').click()
  await btn('放弃修改').click()
  await page.locator('iframe').waitFor({ state: 'detached' })
  await btn('返回插件市场').click()
  await btn('返回').click()
  await btn('回到对话').click()
  await submit('再检查之前的操作还在不在。', [
    call('arrows', 'reverse'),
    { text: '旧操作已经撤下。' },
  ])
  assert.equal(JSON.parse(models.at(-1).receipt).code, 'plugin_missing')
  assert.deepEqual(readdirSync(base), before)
  await shot('06-removed')
})

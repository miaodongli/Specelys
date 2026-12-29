// Windows Chrome, installed SPS. Synthetic projects only. No API connection.
import { run, button, local } from './browser-driver.mjs'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
await run(async ({ page, ctx, btn, project, models, shot, info, restart, visit, network }) => {
  const hub = async () => {
    await btn('工作台').click()
    await page.getByRole('heading', { name: '独立开始' }).waitFor()
  }
  const open = async (name) => button(page.locator('main.wb-home'), name).click()
  const ghost = page.frameLocator('iframe[title="GhostPen 工作台"]:visible')
  const arrows = page.frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
  const board = arrows.locator('g[data-id]')
  const pen = ghost.locator('svg.canvas g[data-arrow]')
  const inventory = async () =>
    page.evaluate(async () =>
      (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json(),
    )
  const protectedNow = async () =>
    page
      .locator('.draft-status')
      .filter({ hasText: /本机草稿|已恢复/ })
      .waitFor()
  const draw = async (f, sel, n = 0) => {
    const rect = await f.locator(sel).first().boundingBox()
    assert(rect?.width > 300)
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2 + n
    await page.mouse.move(x - 92, y - 32)
    await page.mouse.down()
    await page.mouse.move(x + 74, y + 28, { steps: 12 })
    await page.mouse.up()
  }
  const dirty = async (count) =>
    assert.equal(await page.getByLabel('未保存', { exact: true }).count(), count)
  const save = async (name) => {
    const dlg = page.getByRole('dialog', { name: '保存工程' })
    await dlg.getByLabel('文件名或相对路径').fill(name)
    await button(dlg, '确认写入').click()
  }
  const close = async () => {
    await btn('关闭工作台').click()
    await btn('不保存并关闭').click()
    await page.getByRole('heading', { name: '独立开始' }).waitFor()
  }
  const root = local(info.project)
  await project()
  await btn('插件').click()
  for (const name of ['GhostPen', 'Arrow Lab']) {
    await btn(name).click()
    await btn('安装').click()
    await btn('安装并启用').click()
    await btn('打开工作台').waitFor()
    await btn('返回插件市场').click()
  }
  await hub()
  await open('打开项目工作台 lab')
  await open('GhostPen')
  await ghost.locator('svg.canvas').first().waitFor()
  await button(ghost, '反应箭头').click()
  await draw(ghost, 'svg.canvas')
  await pen.first().waitFor()
  const geometry = () =>
    ghost
      .locator('svg.canvas g[data-arrow] polygon')
      .evaluateAll((xs) => xs.map((x) => x.getAttribute('points')))
  const original = await geometry()
  assert.ok(original.length)
  await protectedNow()
  await dirty(1)
  assert.equal((await inventory()).items.length, 1)
  assert(!existsSync(join(root, '.sps-workbench.json')))
  await shot('01-native')
  await btn('打开其他工具').click()
  await open('Arrow Lab')
  await arrows.locator('svg').waitFor()
  await draw(arrows, 'svg')
  await board.first().waitFor()
  const previous = await board.getAttribute('data-from')
  await protectedNow()
  await dirty(2)
  assert.equal((await inventory()).items.length, 2)
  // Reload deliberately discards both renderer instances. Guard dialogs are
  // acknowledged only in this dedicated disposable browser.
  page.on('dialog', async (d) => {
    assert.equal(d.type(), 'beforeunload')
    await d.accept()
  })
  await page.reload()
  await board.first().waitFor()
  await dirty(2)
  assert.equal(await board.getAttribute('data-from'), previous)
  assert.equal(
    await page.getByRole('tab', { name: /Arrow Lab/ }).getAttribute('aria-selected'),
    'true',
  )
  await page.getByRole('tab', { name: /GhostPen/ }).click()
  await pen.first().waitFor()
  // Native import rounds coordinates. Check every vertex, including arrow
  // direction, to a hundredth of a screen unit after the native round-trip.
  const points = (rows) => rows.map((row) => row.split(/[ ,]+/).map(Number))
  const before = points(original),
    after = points(await geometry())
  assert.deepEqual(
    after.map((a) => a.length),
    before.map((a) => a.length),
  )
  const delta = Math.max(...after.flatMap((r, i) => r.map((v, j) => Math.abs(v - before[i][j]))))
  console.log('native round-trip max SVG delta', delta)
  assert(delta < 0.01)
  await shot('02-restored')
  // Cross-tab exclusion. This second tab cannot open the live writer.
  const other = await ctx.newPage()
  await visit(other)
  await button(other, '工作台').click()
  await button(other, '恢复草稿 lab · GhostPen').click()
  await other
    .getByText(
      /请先保存并关闭工程|正在.*窗口|其他.*打开|另一.*工作|其他.*使用|其他.*编辑|其他.*占用|另一.*打开/,
    )
    .first()
    .waitFor({ timeout: 4000 })
  assert.equal(await other.locator('iframe').count(), 0)
  await other.close()
  await button(ghost, '反应箭头').click()
  await draw(ghost, 'svg.canvas', 121)
  await pen.nth(1).waitFor()
  await protectedNow()
  await button(ghost, '保存').click()
  await save('roundtrip.ghostpen')
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="未保存"]').length === 1)
  await page.waitForFunction(
    async () =>
      (await (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json()).items
        .length === 1,
  )
  assert(existsSync(join(root, 'roundtrip.ghostpen')))
  const content = readFileSync(join(root, 'roundtrip.ghostpen'))
  await page.getByRole('tab', { name: /Arrow Lab/ }).click()
  await button(arrows, '反转方向').click()
  await protectedNow()
  const latest = (await inventory()).items[0]
  assert.equal(latest.versions.length, 2)
  const token = latest.versions[0]
  const current = join(
    local(info.home),
    '.specelys',
    'recovery-v1',
    token.meta.id + '.' + token.revision + '.blob',
  )
  // Corrupt a synthetic copy. The intact earlier version must remain usable.
  writeFileSync(current, 'corrupt')
  await restart()
  await hub()
  await shot('03-copies')
  await btn('恢复草稿 lab · Arrow Lab').click()
  await page
    .getByText(/恢复副本损坏|不完整/)
    .first()
    .waitFor()
  await btn('恢复较早副本').click()
  await board.first().waitFor()
  assert.equal(await board.getAttribute('data-from'), previous)
  await protectedNow()
  await close()
  await btn('放弃草稿 lab · Arrow Lab').click()
  await btn('确认放弃草稿').click()
  await page.locator('.draft-line').waitFor({ state: 'hidden' })
  assert.equal((await inventory()).items.length, 0)
  await open('Arrow Lab')
  await arrows.locator('svg').waitFor()
  await draw(arrows, 'svg')
  await board.first().waitFor()
  await protectedNow()
  await restart()
  await hub()
  await open('Arrow Lab')
  await arrows.locator('svg').waitFor()
  assert.equal(await board.count(), 0)
  await btn('关闭工作台').click()
  await btn('恢复草稿 独立工作台 · Arrow Lab').click()
  await board.first().waitFor()
  await dirty(1)
  await close()
  assert.equal((await inventory()).items.length, 0)
  assert.deepEqual(readFileSync(join(root, 'roundtrip.ghostpen')), content)
  assert.equal(models.length, 0)
  console.log(
    'native+SDK reload, geometry, continuation, conflict, earlier recovery, fresh standalone and explicit discard',
    network.filter((e) => e[1].startsWith('/api/drafts/put')).length,
  )
})

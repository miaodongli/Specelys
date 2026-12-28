// Windows + Chrome, temporary Ubuntu HOME. No model or user project is needed.
// SPS_CATALOG contains the SDK example and an independent companion. Set
// SPS_APPEARANCE_GUEST to the latter's display name. Old v1 guests may opt out.
import assert from 'node:assert/strict'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run, button, local } from './browser-driver.mjs'

const other = process.env.SPS_APPEARANCE_GUEST
const oldGuest = process.env.SPS_LEGACY_GUEST === '1'
const oldHost = process.env.SPS_LEGACY_HOST === '1'
const arrows = 'Arrow Lab'
assert.ok(other && other !== arrows, 'Select a second plugin in the fixture catalog')

await run(async ({ page, btn, ctx, info, project, visit, models, shot, dir, network }) => {
  const root = local(info.project)
  const before = readdirSync(root)
  const metrics = []
  const open = async (name) => {
    await btn('插件').click()
    await btn(name).click()
    await btn('安装').click()
    if (!oldHost) await btn('安装并启用').click({ timeout: 48000 })
    await btn('打开工作台').click({ timeout: 48000 })
    const iframe = page.locator('iframe[title="' + name + ' 工作台"]')
    await iframe.waitFor()
    const frame = await (await iframe.elementHandle()).contentFrame()
    await frame.waitForLoadState('load')
    return frame
  }
  const settings = async (tab, theme, size) => {
    await button(tab, '设置').click()
    await button(tab, '通用设置').click()
    if (!oldHost) await tab.locator('#sps-theme').selectOption(theme)
    await tab.locator('#answer-size').selectOption(String(size))
    await button(tab, '关闭').click()
  }
  const check = async (frame, name, size, theme, legacy = false) => {
    if (!legacy)
      await frame.waitForFunction(
        ([size, theme]) => {
          const style = getComputedStyle(document.documentElement)
          return (
            style.getPropertyValue('--sps-font-size') === size + 'px' &&
            document.documentElement.dataset.spsTheme === theme
          )
        },
        [size, theme],
      )
    const got = await frame.evaluate(() => {
      const root = document.documentElement,
        style = getComputedStyle(root)
      let opaque = false
      try {
        void parent.document.body
      } catch {
        opaque = true
      }
      return {
        theme: root.dataset.spsTheme,
        size: style.getPropertyValue('--sps-font-size'),
        ui: style.getPropertyValue('--sps-ui-size'),
        ink: style.getPropertyValue('--sps-color-text'),
        body: getComputedStyle(document.body).fontSize,
        opaque,
      }
    })
    assert.equal(got.opaque, true)
    if (legacy) {
      assert.equal(got.size, '')
      assert.equal(got.theme, undefined)
    } else {
      assert.equal(got.size, size + 'px')
      assert.equal(got.ui, +(4 + size * 0.66).toFixed(2) + 'px')
      assert.equal(
        got.ink,
        await page
          .locator('html')
          .evaluate((root) => getComputedStyle(root).getPropertyValue('--ink')),
      )
      if (name === arrows) assert.equal(got.ui, got.body)
    }
    metrics.push({ name, ...got })
  }
  await project()
  await settings(page, 'dark', 18)
  const drawing = await open(arrows)
  await check(drawing, arrows, 18, 'dark', oldHost)
  const svg = drawing.locator('svg')
  const bounds = await svg.boundingBox()
  const mid = bounds.y + bounds.height / 2
  await page.mouse.move(bounds.x + bounds.width / 2 - 65, mid)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 + 65, mid + 32, { steps: 9 })
  await page.mouse.up()
  await drawing.locator('#status').filter({ hasText: '选中 1' }).waitFor()
  const result = () =>
    svg
      .locator('g[data-id]')
      .evaluateAll((items) => items.map((n) => [n.dataset.id, n.dataset.from, n.dataset.to]))
  const original = await result()
  assert.equal(original.length, 1)
  await shot('01-initial')
  const companion = await open(other)
  await check(companion, other, 18, 'dark', oldGuest || oldHost)
  const start = network.length
  const tab = page.getByRole('tab', { name: /Arrow Lab/ })
  await tab.getByRole('img', { name: '未保存' }).waitFor()
  await settings(page, 'light', 12)
  await check(drawing, arrows, 12, 'light', oldHost)
  await check(companion, other, 12, 'light', oldGuest || oldHost)
  await shot('02-companion')
  await tab.click()
  await settings(page, 'dark', 22)
  await check(drawing, arrows, 22, 'dark', oldHost)
  await check(companion, other, 22, 'dark', oldGuest || oldHost)
  await shot('03-large')
  if (!oldHost) {
    await page.emulateMedia({ colorScheme: 'light' })
    await settings(page, 'system', 16)
    await check(drawing, arrows, 16, 'light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await check(drawing, arrows, 16, 'dark')
    await check(companion, other, 16, 'dark', oldGuest)
    const second = await ctx.newPage()
    await visit(second)
    await settings(second, 'light', 18)
    await check(drawing, arrows, 18, 'light')
    await check(companion, other, 18, 'light', oldGuest)
    await second.close()
    await btn('设置').click()
    await btn('通用设置').click()
    assert.equal(await page.locator('#sps-theme').inputValue(), 'light')
    assert.equal(await page.locator('#answer-size').inputValue(), '18')
    await btn('关闭').click()
  }
  assert.deepEqual(await result(), original)
  assert.equal(await tab.getByRole('img', { name: '未保存' }).count(), 1)
  assert.deepEqual(readdirSync(root), before)
  // A second tab loads the local connection list. Count actual turns, tool
  // reports, steering, computations and saves, not GET /api/agent/connections.
  const effects = network
    .slice(start)
    .filter(([, url]) => /^\/api\/(plugins\/(run|save)|agent(\/(steer|report))?)$/.test(url))
  assert.deepEqual(effects, [])
  assert.equal(models.length, 0)
  writeFileSync(
    join(dir, 'measurements.json'),
    JSON.stringify({ metrics, original, effects }, null, 2),
  )
  console.log(
    'Appearance checks',
    metrics.length,
    'original selection preserved, model and job requests',
    models.length,
    effects.length,
  )
})

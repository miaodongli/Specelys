// Presentation boundaries only. Supply deterministic local windowStatus values,
// independently of the real journal and Core exercised by window-browser.mjs.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { run } from './browser-driver.mjs'

await run(async ({ page, btn, connect, submit, dir, shot, models }) => {
  await connect('OpenAI API')
  const bar = page.getByRole('progressbar', { name: '窗口有效上下文' })
  const tip = page.getByRole('tooltip')
  const meter = page.locator('.window-meter')
  const moveAway = () => page.mouse.move(18, 18)
  const checkVisible = async () => {
    await tip.waitFor()
    const metrics = await tip.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return {
        visible: el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)),
        fits:
          b.left >= 0 &&
          b.right <= innerWidth &&
          b.top >= 0 &&
          b.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth + 1,
        lines: Array.from(el.children).map((n) =>
          Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)),
        ),
      }
    })
    assert.deepEqual(metrics, { visible: true, fits: true, lines: [1, 1, 1] })
  }
  const crop = async (name) => {
    await checkVisible()
    const b = await tip.boundingBox()
    const p = await bar.boundingBox()
    const x = Math.max(0, Math.floor(Math.min(b.x, p.x) - 30)),
      y = Math.floor(b.y) - 26
    const width = Math.min(
      page.viewportSize().width - x,
      Math.ceil(Math.max(b.x + b.width, p.x + p.width) - x + 30),
    )
    await page.screenshot({
      path: join(dir, name + '.png'),
      animations: 'disabled',
      clip: { x, y, width, height: Math.ceil(p.y + p.height - y + 20) },
    })
  }
  await bar.hover()
  await checkVisible()
  assert.match(await tip.innerText(), /0% 已用（剩余 100%）/)
  await moveAway()
  await tip.waitFor({ state: 'hidden' })
  let used = 1704
  await page.route('**/api/library', async (route) => {
    const p = route.request().postDataJSON()
    if (p.action !== 'windowStatus') return route.continue()
    if (used === null) return route.fulfill({ json: {} })
    return route.fulfill({
      json: {
        used,
        capacity: 256000,
        estimated: true,
        turns: 3,
        model: { used: 254000, capacity: 256000 },
        billing: { input: 879321 },
      },
    })
  })
  await submit('整理一下讨论记录。', [{ text: '已确认三项安排。' }])
  const n = models.length
  async function read(amount, label, color) {
    used = amount
    if (amount !== 1704) await page.reload()
    await page.locator('[aria-label="窗口有效上下文"][aria-valuetext="' + label + '"]').waitFor()
    assert.equal(await bar.count(), 1)
    assert.equal(await meter.getAttribute('data-tone'), color)
    assert.equal(await meter.getAttribute('data-risk'), used > 230400 ? 'true' : null)
    assert.equal(
      await bar.getAttribute('aria-valuenow'),
      String(Math.min(100, (100 * used) / 256000)),
    )
    assert.doesNotMatch(await meter.textContent(), /模型|请求|计量|879|254k/)
    assert.equal(await meter.locator('details,summary,.model-meter').count(), 0)
    await bar.hover()
    await checkVisible()
    console.log(label, color, (await tip.innerText()).replaceAll('\n', ' / '))
  }
  await read(1704, '0.67%', 'green')
  assert.equal(
    await tip.innerText(),
    '上下文窗口\n0.67% 已用（剩余 99.33%）\n已用约 1,704 标记，共 256k',
  )
  await crop('01-small')
  const height = await page.locator('.entry').evaluate((el) => el.clientHeight)
  await bar.click()
  await moveAway()
  await tip.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.entry').evaluate((el) => el.clientHeight), height)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await checkVisible()
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await page.keyboard.press('Tab')
  await read(76800, '30%', 'green')
  await read(79360, '31%', 'yellow')
  await crop('02-reference')
  await shot('03-light')
  await read(153600, '60%', 'yellow')
  await read(156160, '61%', 'red')
  await read(230400, '90%', 'red')
  await read(245760, '96%', 'red')
  const motion = () =>
    meter.locator('i').evaluate((el) => getComputedStyle(el, '::after').animationName)
  assert.equal(await motion(), 'window-pulse')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await motion(), 'none')
  await moveAway()
  await btn('设置').click()
  await btn('通用设置').click()
  await page.locator('#sps-theme').selectOption('dark')
  await page.locator('#answer-size').selectOption('22')
  await btn('关闭').click()
  await page.setViewportSize({ width: 375, height: 720 })
  await bar.hover()
  await crop('04-narrow-dark')
  await shot('05-mobile')
  used = null
  await moveAway()
  await page.reload()
  // Wait for the prior conversation, not the temporary empty landing page.
  await page.getByText('已确认三项安排。', { exact: true }).waitFor()
  await meter
    .locator('.window-tip')
    .filter({ hasText: '当前连接没有可核验的历史' })
    .waitFor({ state: 'attached' })
  await bar.hover()
  await tip.getByText('当前连接没有可核验的历史').waitFor()
  assert.equal(await bar.getAttribute('aria-valuenow'), null)
  assert.equal(await bar.getAttribute('aria-valuetext'), '待核算')
  assert.doesNotMatch(await tip.innerText(), /96%|256k/)
  assert.equal(models.length, n)
})

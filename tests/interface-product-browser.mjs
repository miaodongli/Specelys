// Windows Chrome, installed entry, isolated HOME and loopback catalogs.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { run } from './browser-driver.mjs'

await run(async ({ page, project, connect, shot, btn, models, dir }) => {
  const menu = page.getByRole('dialog', { name: '选择模型' })
  const settings = page.getByRole('dialog', { name: '设置' })
  const choose = btn('选择模型')
  const provider = (name) => menu.getByRole('button', { name, exact: true })
  const close = () => settings.getByRole('button', { name: '关闭', exact: true }).click()
  const capture = async (node, name) => {
    await page.mouse.move(1, 1)
    await node.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
  }
  const inside = async (locator) => {
    const box = await locator.evaluate((element) => {
      const { left, top, bottom, right } = element.getBoundingClientRect()
      return [
        left,
        top,
        innerWidth - right,
        innerHeight - bottom,
        element.clientWidth - element.scrollWidth,
      ]
    })
    assert.ok(Math.min(...box) >= -1, JSON.stringify(box))
  }
  const folded = async () => {
    await settings.locator('[data-service]').first().waitFor()
    assert.equal(await settings.locator('[data-service]').count(), 2)
    assert.equal(await settings.locator('.service-heading[aria-expanded=false]').count(), 2)
    assert.equal(await settings.locator('.service-fields, .service-catalog li').count(), 0)
    assert.doesNotMatch(await settings.innerText(), /gpt-5|deepseek-flash|云端|计费|tokens?/i)
  }
  const ids = () =>
    menu.locator('.model-option').evaluateAll((rows) => rows.map((r) => r.dataset.model).sort())
  await page.setViewportSize({ width: 1240, height: 820 })
  await project()
  await connect('DeepSeek API')
  await connect('OpenAI API')
  await page.mouse.move(1, 1)
  await shot('01-home')
  assert.doesNotMatch(await page.locator('.home').innerText(), /云端|权限|计费|tokens?/i)
  assert.equal(await choose.getAttribute('data-provider'), 'openai')
  await choose.click()
  await provider('DeepSeek API').waitFor()
  assert.equal(await menu.locator('.provider-option').count(), 2)
  assert.deepEqual(await ids(), [])
  assert.equal(await menu.locator('input[type=search]').count(), 0)
  await capture(menu, '02-providers')
  await provider('DeepSeek API').click()
  assert.deepEqual(await ids(), ['deepseek-flash', 'deepseek-pro'])
  assert.equal(await choose.getAttribute('data-provider'), 'openai')
  const search = menu.getByRole('searchbox')
  await search.fill('NO_MATCH')
  await menu.getByText('未找到匹配的模型').waitFor()
  await search.press('Escape')
  assert.deepEqual(await ids(), [])
  assert.equal(await provider('DeepSeek API').evaluate((el) => el === document.activeElement), true)
  await provider('OpenAI API').press('ArrowRight')
  assert.equal(await search.inputValue(), '')
  assert.deepEqual(await ids(), ['gpt-5.4', 'gpt-5.4-mini'])
  await capture(menu, '03-models')
  await search.press('ArrowDown')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await ids(), [])
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await choose.getAttribute('data-model'), 'gpt-5.4-mini')
  assert.equal(await choose.evaluate((el) => el === document.activeElement), true)
  await choose.click()
  await provider('DeepSeek API').click()
  await search.fill('PRO')
  assert.deepEqual(await ids(), ['deepseek-pro'])
  await search.press('Enter')
  await menu.locator('.provider-option[aria-current=true][data-provider=deepseek]').waitFor()
  assert.equal(await choose.getAttribute('data-provider'), 'deepseek')
  assert.equal(await choose.getAttribute('data-model'), 'deepseek-pro')
  await provider('管理供应商').click()
  await folded()
  await capture(settings, '04-settings')
  const headers = settings.locator('.service-heading')
  const order = await headers.allTextContents()
  const row = (id) => settings.locator('[data-service=' + id + ']')
  const first = row('openai')
  const second = row('deepseek')
  await first.locator('.service-heading').click()
  assert.deepEqual(await headers.allTextContents(), order)
  assert.equal(await first.locator('.catalog-toggle').getAttribute('aria-expanded'), 'false')
  assert.equal(await first.locator('li').count(), 0)
  await first.locator('.catalog-toggle').click()
  assert.equal(await first.locator('li').count(), 2)
  await second.locator('.service-heading').click()
  assert.equal(await settings.locator('.service-catalog li').count(), 0)
  await first.locator('.service-heading').click()
  assert.equal(await first.locator('.catalog-toggle').getAttribute('aria-expanded'), 'false')
  await btn('关于').click()
  await capture(settings.locator('.about-app'), '05-about')
  await btn('模型').click()
  await folded()
  await close()
  await btn('设置').click()
  await folded()
  await btn('通用设置').click()
  await settings.locator('#sps-theme').selectOption('dark')
  await settings.locator('#answer-size').selectOption('22')
  await close()
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 720 })
    await choose.click()
    await provider('OpenAI API').waitFor()
    await inside(menu)
    await inside(page.locator('.rail'))
    if (width === 390) await shot('06-picker-dark')
    await provider('OpenAI API').click()
    await inside(menu)
    await search.press('Escape')
    await page.keyboard.press('Escape')
    await btn('设置').click()
    await folded()
    await inside(settings.locator('.settings-content'))
    await inside(first)
    // A short Latin name must not break in the middle even at the largest text size.
    for (const title of await headers.locator('b').all()) {
      assert.ok(
        await title.evaluate(
          (node) => node.clientHeight <= parseFloat(getComputedStyle(node).lineHeight) + 1,
        ),
      )
    }
    if (width === 320) await shot('07-settings-dark')
    await second.locator('.service-heading').click()
    await inside(settings.locator('.settings-content'))
    await inside(second)
    await close()
  }
  await page.setViewportSize({ width: 1240, height: 820 })
  await btn('设置').click()
  await btn('通用设置').click()
  await settings.locator('#sps-theme').selectOption('light')
  await settings.locator('#answer-size').selectOption('16')
  await close()
  await btn('帮助').click()
  await capture(page.getByRole('dialog', { name: '帮助' }), '08-help')
  await btn('关闭').click()
  await btn('插件').click()
  const artwork = async (node) => {
    const svg = node.locator('svg.plugin-icon')
    await svg.waitFor()
    assert.equal(await svg.locator('text, image, foreignObject').count(), 0)
    return svg.evaluate((el) => el.querySelector('g').innerHTML)
  }
  const plugins = ['Arrow Lab', 'GhostFTIR', 'GhostXPS']
  const icons = new Map()
  for (const label of plugins) icons.set(label, await artwork(btn(label)))
  assert.equal(new Set(icons.values()).size, 3)
  await page.mouse.move(1, 1)
  await shot('09-market')
  for (const label of plugins) {
    await btn(label).click()
    assert.equal(await artwork(page.locator('.mp-hero')), icons.get(label))
    await btn('安装').click()
    await btn('安装并启用').click({ timeout: 48000 })
    await btn('打开工作台').waitFor({ timeout: 48000 })
    await btn('返回插件市场').click()
  }
  await btn('工作台').click()
  for (const label of plugins) assert.equal(await artwork(btn(label)), icons.get(label))
  await page.mouse.move(1, 1)
  await shot('10-workbench')
  await btn('Arrow Lab').click()
  const tab = page.getByRole('tab', { name: 'Arrow Lab' })
  assert.equal(await artwork(tab), icons.get('Arrow Lab'))
  await btn('回到对话').click()
  assert.equal(await artwork(page.locator('.resume')), icons.get('Arrow Lab'))
  assert.equal(models.length, 0)
  console.log(
    'Verified provider isolation, navigation, folded settings, 3 screen widths, consistent plugin artwork and no inference',
  )
})

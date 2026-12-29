// Installed CLI, real browser, independent packages. The provider is scripted.
import { run, call, local, button } from './browser-driver.mjs'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await run(async ({ page, btn, project, info, connect, submit, shot, models, restart }) => {
  await project()
  await connect('OpenAI API')
  await btn('插件').click()
  for (const name of ['GhostPen', 'Arrow Lab']) {
    await btn(name).click()
    await btn('安装').click()
    await btn('安装并启用').click()
    await btn('打开工作台').waitFor()
    await btn('返回插件市场').click()
  }
  const openLab = async () => {
    await btn('工作台').click()
    await btn('打开项目工作台 lab').click()
  }
  const frame = (title) => page.frameLocator('iframe[title="' + title + ' 工作台"]:visible')
  const ghost = frame('GhostPen')
  const arrows = frame('Arrow Lab')
  const modal = page.getByRole('dialog', { name: '关闭工作台' })
  const saving = page.getByRole('dialog', { name: '保存工程' })
  const input = saving.getByLabel('文件名或相对路径')
  const projectRoot = local(info.project)
  const write = async (path) => {
    await input.fill(path)
    await button(saving, '确认写入').click()
  }
  const selected = async () => {
    const tab = page.getByRole('tab', { name: /GhostPen/ })
    await tab.click()
    await ghost.locator('svg.canvas g[data-arrow]').first().waitFor()
  }
  await openLab()
  await page.getByRole('heading', { name: '可用工具' }).waitFor()
  await btn('GhostPen').click()
  await btn('展开 Agent').click()
  await submit('只在这张新工程里画一支箭头。', [
    call('ghostpen', 'new', {
      ops: [{ op: 'arrow.create', kind: 'reaction', from: [-3, 0], to: [2, 0] }],
    }),
    { text: '第一份工程有了。' },
  ])
  await selected()
  const ends = async () =>
    ghost
      .locator('svg.canvas g[data-arrow] polygon')
      .evaluateAll((items) => items.map((el) => el.getAttribute('points')))
  const original = await ends()
  assert.ok(original.length > 0)
  await btn('打开其他工具').click()
  await btn('Arrow Lab').click()
  await submit('当前工程另画一支箭头。', [
    call('arrows', 'add', { from: [80, 40], to: [320, 296] }),
    { text: '第二份工程有了。' },
  ])
  await arrows.locator('g[data-id]').waitFor()
  await btn('关闭工作台').click()
  assert.equal(await modal.getByRole('checkbox').count(), 2)
  await shot('01-dirty')
  await btn('保存进度').click()
  await write('第一稿.ghostpen')
  await input.waitFor()
  await button(saving, '取消').click()
  assert.equal(await page.getByRole('tab').count(), 2)
  assert(existsSync(join(projectRoot, '第一稿.ghostpen')))
  assert(!existsSync(join(projectRoot, '.sps-workbench.json')))
  assert.equal(await page.getByLabel('未保存', { exact: true }).count(), 1)
  await btn('关闭工作台').click()
  await btn('保存进度').click()
  await write('第二稿.arrows.json')
  await page.getByRole('heading', { name: '独立开始' }).waitFor()
  const obj = JSON.parse(readFileSync(join(projectRoot, '.sps-workbench.json')))
  assert.equal(obj.layout.tabs.filter((t) => t.reference).length, 2)
  await restart()
  await openLab()
  await arrows.locator('g[data-id]').waitFor()
  await selected()
  assert.deepEqual(await ends(), original)
  assert.equal(await page.getByLabel('未保存', { exact: true }).count(), 0)
  await shot('02-reopened')
  await btn('工作台').click()
  await btn('Arrow Lab').click()
  await btn('展开 Agent').click()
  await submit('在独立工作台画一支箭头。', [
    call('arrows', 'add', { from: [40, 80], to: [200, 180] }),
    { text: '独立工程。' },
  ])
  const output = '委托.arrows.json'
  const delegated = () =>
    submit(
      '请将当前独立工作台的工程保存为 ' + output + '。',
      [call('arrows', 'save', {}, { output }), { text: '返回委托结果。' }],
      true,
    )
  await delegated()
  await input.waitFor()
  assert(await input.evaluate((e) => e.readOnly))
  assert.equal(await input.inputValue(), output)
  await button(saving, '取消').click()
  await page.locator('.msg.agent', { hasText: '返回委托结果。' }).first().waitFor()
  assert(!existsSync(join(projectRoot, output)))
  assert.equal(JSON.parse(models.at(-1).receipt).ok, false)
  await delegated()
  await input.waitFor()
  await saving.getByLabel('保存位置').selectOption({ label: '归入项目 · lab' })
  await shot('03-destination')
  await button(saving, '确认写入').click()
  await page.locator('.msg.agent', { hasText: '返回委托结果。' }).nth(1).waitFor()
  assert.equal(JSON.parse(models.at(-1).receipt).ok, true)
  assert.equal(JSON.parse(readFileSync(join(projectRoot, output))).arrows.length, 1)
  assert.equal(await page.locator('.project-work').innerText(), '独立工作台')
  assert(!JSON.stringify(models).includes(info.project))
  console.log(
    'Atomic close, cancelled second save, two formats restored, cancelled delegation and scoped save confirmed.',
  )
})

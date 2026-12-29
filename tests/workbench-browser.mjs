// Production UI with an empty home, four independently packaged guests and no credentials.
import { run, button, local } from './browser-driver.mjs'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await run(async ({ page, btn, info, shot, models, network, restart, connect, submit }) => {
  const index = () =>
    page.evaluate(() =>
      fetch('/api/library', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-SPS': 'workbench' },
        body: '{"action":"index"}',
      }).then((r) => r.json()),
    )
  const hub = async () => {
    await btn('工作台').click()
    await page.getByRole('heading', { name: '独立开始' }).waitFor()
  }
  const main = (name) => button(page.locator('main.wb-home'), name)
  const frame = (name) => page.frameLocator('iframe[title="' + name + ' 工作台"]:visible')
  const save = async (path, where) => {
    const dialog = page.getByRole('dialog', { name: '保存工程' })
    if (where === 'folder') {
      await button(dialog, '选择文件夹').click()
      const picker = page.getByRole('dialog', { name: '选择保存文件夹' })
      await picker.getByLabel('本机文件夹', { exact: true }).fill(info.home)
      await button(picker, '使用此文件夹').click()
    } else if (where)
      await dialog.getByLabel('保存位置').selectOption({ label: '归入项目 · ' + where })
    await dialog.getByLabel('文件名或相对路径').fill(path)
    await button(dialog, '确认写入').click()
  }
  const draw = async (f) => {
    const rect = await f.locator('svg').boundingBox()
    const y = rect.y + rect.height / 2
    await page.mouse.move(rect.x + rect.width / 2 - 75, y - 17)
    await page.mouse.down()
    await page.mouse.move(rect.x + rect.width / 2 + 70, y + 32, { steps: 8 })
    await page.mouse.up()
    await f.locator('g[data-id]').first().waitFor()
    await page.getByLabel('未保存', { exact: true }).first().waitFor()
  }
  const arrows = 'Arrow Lab'
  const launcher = async (project) => {
    await hub()
    await main('打开项目工作台 ' + project).click()
  }
  const project = async (name) => {
    if (name !== 'lab') mkdirSync(join(local(info.home), name))
    await hub()
    await main('添加项目').click()
    await page.getByPlaceholder('粘贴 Windows 或 Ubuntu 路径').fill(info.home + '/' + name)
    await btn('使用此文件夹').click()
    await page.getByRole('heading', { name: '可用工具' }).waitFor()
  }
  await hub()
  assert.equal(await page.locator('iframe').count(), 0)
  await shot('01-clean')
  await main('插件市场').click()
  for (const name of [arrows, 'GhostPen', 'GhostFTIR', 'GhostXPS']) {
    await btn(name).click()
    await btn('安装').click()
    await btn('安装并启用').click({ timeout: 45000 })
    await btn('打开工作台').waitFor({ timeout: 45000 })
    await btn('返回插件市场').click()
  }
  assert.equal(await page.locator('iframe').count(), 0)
  await hub()
  await shot('02-global')
  for (const name of ['GhostPen', 'GhostFTIR', 'GhostXPS', arrows]) {
    await main(name).click()
    const f = frame(name)
    await f.locator('body').waitFor()
    await page.getByRole('tab', { name }).waitFor()
    if (name === 'GhostPen') {
      await f.locator('svg.canvas').first().waitFor()
      assert.equal(
        await f
          .locator(
            'svg.canvas :is([data-arrow],[data-atom],[data-bond],[data-label],[data-shape],[data-text])',
          )
          .count(),
        0,
      )
    } else if (name !== arrows) {
      await f.locator('button').first().waitFor()
      assert.equal(await f.locator('[data-sample],.sample-row, .target-row').count(), 0)
      console.log(name, (await f.locator('body').innerText()).slice(0, 125))
    }
    await shot('03-' + name)
    if (name !== arrows) await hub()
  }
  assert.equal(network.filter(([, p]) => p === '/api/plugins/run').length, 0)
  const f = frame(arrows)
  await draw(f)
  await btn('展开 Agent').click()
  await page.getByRole('option', { name: '新独立对话' }).waitFor({ state: 'attached' })
  assert.equal((await index()).chats.length, 0)
  assert.equal((await index()).projects.length, 0)
  await btn('收起 Agent').click()
  await btn('关闭工作台').click()
  await btn('取消').click()
  assert.equal(await page.locator('iframe').count(), 4)
  await f.locator('#save').press('Enter')
  await save('local.arrows.json', 'folder')
  const saved = join(local(info.home), 'local.arrows.json')
  await page.getByLabel('未保存', { exact: true }).first().waitFor({ state: 'hidden' })
  assert.equal(JSON.parse(readFileSync(saved)).arrows.length, 1)
  assert.equal((await index()).projects.length, 0)
  await f.locator('#reverse').click()
  await project('lab')
  await main(arrows).click()
  await f.locator('#drawing').waitFor({ state: 'attached' })
  assert.equal(await f.locator('g[data-id]').count(), 0)
  await draw(f)
  await btn('展开 Agent').click()
  await page.getByRole('option', { name: '新项目对话' }).waitFor({ state: 'attached' })
  await page.getByRole('separator').press('ArrowLeft')
  const width = await page.locator('.talk').evaluate((t) => t.offsetWidth)
  await shot('04-project')
  await btn('打开其他工具').click()
  await main('GhostPen').click()
  await frame('GhostPen').locator('svg.canvas').first().waitFor()
  await page.getByRole('tab', { name: arrows }).click()
  await btn('关闭工作台').click()
  await btn('保存进度').click()
  await save('missing-dir/test.arrows.json')
  await page.getByRole('alert').filter({ hasText: '保存失败' }).waitFor()
  await btn('关闭提示').click()
  assert.equal(await page.locator('iframe').count(), 6)
  await btn('关闭工作台').click()
  await btn('保存进度').click()
  await save('draft.arrows.json')
  await page.getByRole('heading', { name: '独立开始' }).waitFor()
  const root = local(info.project)
  const layout = join(root, '.sps-workbench.json')
  const content = readFileSync(layout, 'utf8')
  assert(!content.includes('arrows.json') && !content.includes('from') && !content.includes('chat'))
  assert.equal(JSON.parse(content).layout.tabs.length, 2)
  assert.equal(await page.locator('iframe').count(), 4)
  await launcher('lab')
  await f.locator('g[data-id]').waitFor()
  assert.equal(await page.locator('.talk').evaluate((t) => t.offsetWidth), width)
  await f.locator('#reverse').click()
  await f.locator('#save').click()
  await save('draft.arrows.json')
  await page.getByText('文件已存在', { exact: true }).waitFor()
  const target = join(root, 'draft.arrows.json')
  writeFileSync(target, 'someone else')
  await btn('覆盖文件').click()
  await f
    .locator('output')
    .filter({ hasText: /变化|覆盖/ })
    .waitFor()
  assert.equal(readFileSync(target, 'utf8'), 'someone else')
  await btn('关闭工作台').click()
  await btn('不保存并关闭').click()
  await main(arrows).click()
  await f.locator('g[data-id]').waitFor()
  await page.locator('.project-work').filter({ hasText: '独立工作台' }).waitFor()
  await f.locator('#save').press('Enter')
  await save('归档.arrows.json', 'lab')
  await page.getByLabel('未保存', { exact: true }).first().waitFor({ state: 'hidden' })
  assert(existsSync(join(root, '归档.arrows.json')))
  await project('新项目')
  await main(arrows).click()
  await f.locator('#drawing').waitFor({ state: 'attached' })
  assert.equal(await f.locator('g[data-id]').count(), 0)
  await hub()
  await shot('05-projects')
  await page.setViewportSize({ width: 750, height: 800 })
  await shot('06-narrow')
  await page.setViewportSize({ width: 1550, height: 960 })
  assert.equal(models.length, 0)
  assert.equal((await index()).chats.length, 0)
  await restart()
  await launcher('lab')
  await page
    .getByRole('alert')
    .filter({ hasText: /文件|工程/ })
    .first()
    .waitFor()
  assert.equal(await page.locator('iframe[title="Arrow Lab 工作台"]').count(), 0)
  await btn('打开其他工具').click()
  await page.getByText('归档.arrows.json', { exact: true }).click()
  await f.locator('g[data-id]').waitFor()
  await btn('返回对话').click()
  await connect()
  await submit('当前项目记录测试', [{ text: '当前项目已选中。' }])
  await btn('新对话').click()
  await hub()
  await main(arrows).click()
  await btn('展开 Agent').click()
  await page.getByRole('option', { name: '新独立对话' }).waitFor({ state: 'attached' })
  assert.equal(await page.locator('.agent-target option').count(), 1)
  await launcher('lab')
  await page.locator('.agent-target select').waitFor()
  assert.equal(await page.locator('.agent-target option').count(), 2)
  await page.locator('.agent-target select').selectOption({ index: 0 })
  await page.locator('.msg.agent').waitFor({ state: 'hidden' })
  await page.locator('.agent-target select').selectOption({ index: 1 })
  await page.getByText('当前项目已选中。', { exact: true }).first().waitFor()
  assert.equal(await f.locator('g[data-id]').count(), 1)
  await shot('07-old-chat')
})

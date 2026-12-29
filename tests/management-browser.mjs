// Windows Chrome. The local catalog contains the unmodified v1 SDK sample.
// Keep one Core turn open across every transition, including stale attempts.
import assert from 'node:assert/strict'
import { run, tool, discover } from './browser-driver.mjs'
await run(async ({ page, project, connect, submit, btn, models, network, shot }) => {
  await project()
  await connect('OpenAI API')
  const prompt = page.getByRole('group', { name: '待审批' })
  const manage = (action) => tool('plugin_manage', { plugin: 'arrows', action })
  const search = tool('plugin_search', { query: 'arrows' })
  const catalog = () => discover('arrows')
  const steps = [
    search,
    tool('plugin_inspect', { candidate: '@candidate' }),
    tool('plugin_install', { candidate: '@candidate' }),
    catalog(),
    manage('disable'),
    catalog(),
    manage('enable'),
    catalog(),
    manage('uninstall'),
    catalog(),
    search,
    { text: '已验证目录与可用操作。' },
  ]
  await submit('请依次检查、安装演示插件，核对在全局停用、启用和卸载时的可用状态。', steps, true)
  const expected = ['安装并启用插件', '停用本机插件', '启用插件', '卸载本机插件']
  for (const [index, label] of expected.entries()) {
    await prompt.getByText(label, { exact: true }).waitFor()
    if (index === 0) await shot('01-confirm')
    await btn(index === 0 ? '安装并启用' : '允许一次').click()
  }
  await page
    .locator('.msg.agent')
    .filter({ hasText: steps.at(-1).text })
    .waitFor({ timeout: 35000 })
  const output = (i) => JSON.parse(models[i + 1].receipt)
  assert.equal(output(0).items[0].installed, false)
  assert.equal(output(1).source, 'catalog')
  assert.equal(output(1).installed, false)
  assert.equal(output(1).trusted, false)
  assert.equal(output(1).compatible, true)
  for (const i of [2, 4, 6, 8]) assert.equal(output(i).ok, true, 'management call ' + i)
  for (const i of [3, 7]) assert.ok(output(i).data.length, 'discover ' + i)
  for (const i of [5, 9]) assert.equal(output(i).code, 'plugin_missing')
  assert.equal(output(10).items[0].installed, false)
  assert(!network.some(([, path]) => path === '/api/plugins/import'))
  console.log(
    'Catalog install, disable, re-enable, and remove with live discovery, one conversation.',
  )
})

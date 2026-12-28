// Synthetic, isolated Windows Chrome coverage. Exercise user controls and inspect
// the actual loopback provider exchange rather than trusting the rendered answer.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { run, local, tool } from './browser-driver.mjs'

await run(async ({ page, btn, info, project, connect, submit, shot, models }) => {
  const base = local(info.home),
    external = info.home + '/safe samples',
    folder = join(base, 'safe samples')
  const marker = 'LOCAL_ONLY_' + randomUUID()
  mkdirSync(folder)
  writeFileSync(join(folder, 'guide.md'), 'external code 7531')
  writeFileSync(join(folder, 'private.vms'), marker)
  writeFileSync(join(folder, 'renamed.md'), '# local\n1.003,2.094\n2.004,2.092\n' + marker)
  writeFileSync(join(folder, 'encoded.md'), Buffer.from(marker.repeat(14)).toString('base64'))
  writeFileSync(join(folder, 'secrets.key'), marker)
  await project()
  await connect('DeepSeek API')
  if (process.env.SPS_CHECK_AUTONOMOUS === '1') {
    await btn('权限模式 · 自动审批').click()
    await page.getByRole('button', { name: /^自主执行 在已委托范围内连续操作/ }).click()
    await btn('权限模式 · 自主执行').waitFor()
    console.log('Verified autonomous mode in this isolated project.')
  }
  await page.setViewportSize({ width: 1344, height: 756 })
  await shot('01-home')
  await btn('项目与工具').click()
  await btn('引用外部资源').click()
  const dialog = page.getByRole('dialog', { name: '引用外部资源' })
  await dialog.getByRole('textbox').fill(external)
  await btn('插入引用').click()
  const draft = page.getByRole('textbox', { name: '给 Agent 发送消息' })
  const value = await draft.inputValue()
  assert.equal(value.trim(), '"' + external + '"')
  const query = '只看目录中的普通文件，来自 ' + value
  const read = (file) => tool('resource_access', { mode: 'read', source: '@source', file })
  const card = page.getByRole('group', { name: '待审批' })
  const answer = async (label) => {
    await page.locator('.msg.agent').filter({ hasText: label }).last().waitFor({ timeout: 35000 })
    await btn('发送').waitFor()
  }
  await submit(
    query,
    [
      read('guide.md'),
      read('private.vms'),
      read('renamed.md'),
      read('encoded.md'),
      read('../lab/source.txt'),
      { text: '已核对边界' },
    ],
    true,
  )
  await card.getByText('读取外部普通文件').waitFor()
  assert.equal(await page.locator('.lab-cat[data-state=waiting_approval]').count(), 1)
  await card.getByRole('combobox').selectOption('project')
  await shot('02-grant')
  await btn('允许').click()
  await answer('已核对边界')
  assert.equal(JSON.parse(models[1].receipt).text, 'external code 7531')
  for (const n of [2, 3, 4, 5]) assert.equal(JSON.parse(models[n].receipt).ok, false)
  await submit(query, [read('guide.md'), { text: '复用已有授权' }])
  assert.equal(JSON.parse(models.at(-1).receipt).text, 'external code 7531')
  await btn('设置').click()
  await btn('权限').click()
  await btn('撤销').waitFor()
  await shot('03-scopes')
  await btn('撤销').click()
  await page.getByText('当前没有保留的授权。').waitFor()
  await btn('关闭').click()
  await submit(query, [read('guide.md'), { text: '撤销后不再允许' }], true)
  await card.waitFor()
  await btn('拒绝').click()
  await answer('撤销后不再允许')
  assert.equal(JSON.parse(models.at(-1).receipt).code, 'permission_denied')
  const recent = readFileSync(join(base, 'request-' + models.at(-1).n + '.json'), 'utf8')
  assert(!recent.includes('external code 7531'))
  for (const { n } of models) {
    const raw = readFileSync(join(base, 'request-' + n + '.json'), 'utf8')
    assert(
      !raw.includes(marker) &&
        !raw.includes(external) &&
        !raw.includes(Buffer.from(marker).toString('base64').slice(0, 40)),
    )
  }
  await page.setViewportSize({ width: 390, height: 750 })
  await submit(query, [read('guide.md')], true)
  await card.waitFor()
  await shot('04-narrow')
  assert(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await btn('停止').click()
  await btn('发送').waitFor()
  console.log(
    'Permit repeated reads, revoke, deny, stop. No original, encoded copy, absolute path, traversal or stale thread output escaped.',
  )
})

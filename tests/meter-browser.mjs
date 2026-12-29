// This regression uses the real installed app and holds a local provider reply.
// Keep the running task alive while the composer is unmounted and mounted again.
import assert from 'node:assert/strict'
import { run, call } from './browser-driver.mjs'

await run(async ({ page, btn, submit, connect, wait, send, shot, models }) => {
  const bar = page.getByRole('progressbar', { name: '窗口有效上下文' })
  const used = () => bar.getAttribute('aria-valuenow')
  const tabs = page.getByRole('group', { name: 'Agent 侧栏' })
  await connect('OpenAI API')
  await btn('插件').click()
  await btn('Arrow Lab').click()
  await btn('安装').click()
  await btn('安装并启用').click()
  await btn('打开工作台').click()
  await btn('展开 Agent').click()
  await submit('先讨论布局，不要保存。', [{ text: '左侧画一条线，右侧留白。' }])
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[aria-label="窗口有效上下文"]')?.getAttribute('aria-valuenow'),
      ) > 0,
  )
  const previous = await used()
  await submit(
    '继续。',
    [
      call('arrows', 'add', { from: [45, 70], to: [145, 220] }),
      { text: '本轮已完成。', hold: true },
    ],
    true,
  )
  await wait('hold')
  try {
    assert.equal(await used(), previous)
    await tabs.getByRole('button', { name: '操作记录' }).click()
    await bar.waitFor({ state: 'detached' })
    await tabs.getByRole('button', { name: '对话', exact: true }).click()
    await btn('停止').waitFor()
    await shot('01-remount')
    assert.equal(await used(), previous, '切回对话丢失了窗口的上轮用量')
    await btn('收起 Agent').click()
    await btn('展开 Agent').click()
    assert.equal(await used(), previous)
    await btn('展开对话').click()
    await page.locator('.home .composer').waitFor()
    assert.equal(await used(), previous)
  } finally {
    send({ release: true })
  }
  await btn('发送').waitFor()
  await page.waitForFunction(
    (before) =>
      Number(
        document.querySelector('[aria-label="窗口有效上下文"]')?.getAttribute('aria-valuenow'),
      ) > Number(before),
    previous,
  )
  console.log('committed window', previous, '→', await used())
  assert.equal(models.length, 3)
})

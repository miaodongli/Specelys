import assert from 'node:assert/strict'
import { run } from './browser-driver.mjs'

// Model config changes and new conversations exercise different ownership boundaries.
await run(async ({ page, btn, connect, submit, send, wait, models, shot }) => {
  const bar = page.getByRole('progressbar', { name: '窗口有效上下文' })
  const value = () => bar.getAttribute('aria-valuenow')
  const ready = async (before) => {
    await page.waitForFunction(
      (n) =>
        Number(
          document.querySelector('[aria-label="窗口有效上下文"]')?.getAttribute('aria-valuenow'),
        ) > n,
      Number(before),
    )
    return value()
  }
  await connect('DeepSeek API')
  await connect('OpenAI API')
  assert.equal(await value(), '0')
  await submit('先说清楚排版。', [{ text: '保留右边空白。', hold: true }], true)
  await wait('hold')
  try {
    await shot('01-new-window')
    assert.equal(await value(), '0', '首次回复完成前仍有一个已知的空窗口')
  } finally {
    send({ release: true })
  }
  await btn('发送').waitFor()
  const prior = await ready(0)
  const first = new URL(page.url()).hash
  await btn('选择模型').click()
  await page.locator('.picker-popup').getByRole('button', { name: 'DeepSeek API' }).click()
  await page.locator('.model-option[data-model="deepseek-flash"]').click()
  await page.getByText(/切换至 deepseek-flash/).waitFor()
  assert.equal(await value(), prior)
  await submit('继续排版。', [{ text: '已按原计划保留右边空白。', hold: true }], true)
  await wait('hold')
  try {
    assert.equal(await value(), prior)
    await btn('新对话').click()
    await page.locator('.greeting').waitFor()
    assert.equal(await value(), '0', '隔离新对话')
    await page.locator('.thread-item').filter({ hasText: '先说清楚排版' }).first().click()
    await btn('停止').waitFor()
    assert.equal(new URL(page.url()).hash, first)
    assert.equal(await value(), prior, '返回运行中的对话应立即恢复原来的读数')
    await bar.hover()
    await shot('02-returned')
  } finally {
    send({ release: true })
  }
  await btn('发送').waitFor()
  const after = await ready(prior)
  await page.reload()
  await ready(0)
  assert.equal(await value(), after)
  assert.deepEqual(
    models.map((m) => m.model),
    ['gpt-5.4-mini', 'deepseek-flash'],
  )
  console.log('Switched model, other chat, return, cold reload', prior, after)
})

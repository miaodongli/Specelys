// Chromium + packaged Core. The loopback provider supplies controlled metering
// (including cache hits). The UI never receives an injected percentage.
import { run, tool, call, discover, local } from './browser-driver.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const usage = (p) => ({
  input_tokens: 2560 * p - 20,
  input_tokens_details: { cached_tokens: 1987 * p },
  output_tokens: 20,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 2560 * p,
})
await run(async ({ page, btn, shot, models, submit, connect, send, wait, info, restart }) => {
  const meter = page.locator('.window-meter')
  const bar = meter.getByRole('progressbar')
  const read = async (before = 0) => {
    await page.waitForFunction(
      (n) =>
        Number(
          document.querySelector('[aria-label="窗口有效上下文"]')?.getAttribute('aria-valuenow'),
        ) > n,
      before,
    )
    const value = Number(await bar.getAttribute('aria-valuenow'))
    assert(value > 0 && value < 1)
    assert.equal(await meter.getAttribute('data-tone'), 'green')
    assert.equal(await meter.getAttribute('data-risk'), null)
    assert.equal(await meter.locator('details,summary,.model-meter,.window-details').count(), 0)
    assert.doesNotMatch(await meter.textContent(), /模型|本窗口累计|计量|运行实例/)
    return value
  }
  await connect('OpenAI API')
  assert.equal(await bar.getAttribute('aria-valuenow'), '0')
  let prior = 0
  for (const p of [30, 31, 60, 61]) {
    await submit('仅核对第' + p + '项', [{ text: '确认 ' + p, usage: usage(p) }])
    prior = await read(prior)
    console.log('reported model %', p, 'committed window %', prior)
    if (p === 31) {
      await bar.hover()
      await page.getByRole('tooltip').waitFor()
      await shot('01-logical-window')
    }
  }
  for (const p of [90, 91, 96]) {
    const a = '已整理 ' + p
    const start = models.length
    await submit(
      '继续第' + p + '项',
      [
        { text: a, usage: usage(p) },
        { text: '本机测试摘要 ' + p, usage: usage(3), hold: true },
      ],
      true,
    )
    await wait('hold')
    await page
      .locator('.turn-activity .activity-preview')
      .filter({ hasText: /正在压缩|我在压缩/ })
      .first()
      .waitFor()
    assert.equal(await read(), prior, '运行时压缩不能替代已提交的窗口读数')
    if (p === 96) {
      await bar.hover()
      await shot('02-compact-96')
    }
    send({ release: true })
    await page.locator('.msg.agent').filter({ hasText: a }).last().waitFor()
    await btn('发送').waitFor()
    assert.equal(models.length - start, 2)
    prior = await read(prior)
    assert(
      (await page
        .locator('.turn-activity .activity-preview')
        .filter({ hasText: '上下文整理好了' })
        .count()) > 0,
    )
  }
  await btn('插件').click()
  await btn('Arrow Lab').click()
  await btn('安装').click()
  await btn('安装并启用').click()
  await btn('打开工作台').click()
  await btn('展开 Agent').click()
  const q = page.getByRole('textbox', { name: '给 Agent 发送消息' })
  await q.waitFor()
  const m = await page.getByRole('button', { name: '权限模式 · 自动审批' }).count()
  if (m) {
    await btn('权限模式 · 自动审批').click()
    await page.getByRole('button', { name: /^自主执行 在已委托范围内/ }).click()
  }
  const frame = page.frameLocator('iframe[title="Arrow Lab 工作台"]')
  const plans = ['好的，我打算先排版，然后在右方留白。', '按前面的思路执行。']
  await submit('窗口目标是整理两幅矢量图，不要保存。', [
    discover('arrows', 'add'),
    call('arrows', 'add', { from: [80, 220], to: [350, 440] }),
    { text: plans[0], usage: usage(30) },
  ])
  const independent = await read()
  await frame.locator('g[data-id]').waitFor()
  await submit('按刚才那个方案', [
    tool('window_task', { action: 'update', plan: '先排版，然后在右方留白。' }),
    call('arrows', 'add', { from: [120, 110], to: [440, 260] }),
    { text: plans[1], usage: usage(31) },
  ])
  await read(independent)
  assert.equal(await frame.locator('g[data-id]').count(), 2)
  const hash = new URL(page.url()).hash
  const peek = () =>
    JSON.stringify(
      JSON.parse(
        readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
      ).input,
    )
  assert.match(peek(), /右方留白/)
  await shot('03-independent')
  await btn('关闭工作台').click()
  await btn('不保存并关闭').click()
  await restart(hash)
  await submit('按刚才那个方案继续', [{ text: '已接续独立对话。' }])
  assert.match(peek(), /窗口目标是整理两幅矢量图/)
  assert.match(peek(), /右方留白/)
  assert.equal(await page.locator('iframe').count(), 0)
})

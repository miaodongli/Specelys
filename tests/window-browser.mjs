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
  const details = page.locator('.window-meter')
  let meter = details
  const read = async (p) => {
    const progress = meter.getByRole('progressbar')
    await page.waitForFunction(
      (p) =>
        Number(
          document
            .querySelector((p ? '.model-meter' : '.window-meter') + ' [role=progressbar]')
            ?.getAttribute('aria-valuenow'),
        ) === p,
      p,
    )
    assert.equal(await progress.getAttribute('aria-valuetext'), p + '%')
    assert.equal(
      await meter.getAttribute('data-tone'),
      p <= 30 ? 'green' : p <= 60 ? 'yellow' : 'red',
    )
    assert.equal(await meter.getAttribute('data-risk'), p > 90 ? 'true' : null)
    const color = await meter.locator('i').evaluate((el) => getComputedStyle(el).backgroundColor)
    console.log('meter', p, color)
  }
  await connect('OpenAI API')
  await read(0)
  await details.locator('summary').click()
  meter = details.locator('.model-meter')
  for (const p of [30, 31, 60, 61]) {
    await submit('仅核对第' + p + '项', [{ text: '确认 ' + p, usage: usage(p) }])
    await read(p)
    if (p === 31) await shot('01-yellow')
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
    await details.getByText(/正在压缩|我在压缩/).waitFor()
    await read(p)
    if (p === 96) {
      await meter.getByText(/245,760.*256,000/).waitFor()
      await shot('02-compact-96')
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(
        await meter.locator('i').evaluate((e) => getComputedStyle(e, '::after').animationName),
        'none',
      )
    }
    send({ release: true })
    await page.locator('.msg.agent').filter({ hasText: a }).last().waitFor()
    await btn('发送').waitFor()
    assert.equal(models.length - start, 2)
    assert(
      (await page
        .locator('.turn-activity .activity-preview')
        .filter({ hasText: '上下文整理好了' })
        .count()) > 0,
    )
  }
  await details.locator('summary').click()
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
  await details.locator('summary').click()
  await submit('窗口目标是整理两幅矢量图，不要保存。', [
    discover('arrows', 'add'),
    call('arrows', 'add', { from: [80, 220], to: [350, 440] }),
    { text: plans[0], usage: usage(30) },
  ])
  await read(30)
  await frame.locator('g[data-id]').waitFor()
  await submit('按刚才那个方案', [
    tool('window_task', { action: 'update', plan: '先排版，然后在右方留白。' }),
    call('arrows', 'add', { from: [120, 110], to: [440, 260] }),
    { text: plans[1], usage: usage(31) },
  ])
  await read(31)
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

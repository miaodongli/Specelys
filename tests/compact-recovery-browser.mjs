// The test service is the only model. Use the real Core compactor and cancel
// while its provider response is suspended. Neither old summaries nor failed
// response bodies are valid SPS journal items.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run, local } from './browser-driver.mjs'
const usage = (total_tokens) => ({
  input_tokens: total_tokens - 40,
  output_tokens: 40,
  total_tokens,
  input_tokens_details: { cached_tokens: 120 },
})
await run(async ({ page, btn, info, connect, submit, send, wait, models, shot, restart }) => {
  const read = () =>
    JSON.stringify(
      JSON.parse(
        readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
      ).input,
    )
  const canceled = async () => {
    await btn('停止').click()
    await btn('发送').waitFor()
    send({ release: true })
  }
  await connect('OpenAI API')
  await submit('记住主图只允许两种颜色。', [
    { text: '保留蓝色和绿色。PALETTE_191', usage: usage(1800) },
  ])
  const hash = new URL(page.url()).hash
  await submit(
    '核对未完成的文字。',
    [
      { text: '压缩前草案。UNCOMMITTED_191', usage: usage(245760) },
      { text: 'NEVER_USE_CANCELED_191', hold: true, usage: usage(600) },
    ],
    true,
  )
  await wait('hold')
  await page
    .getByText(/我在压缩|正在压缩/)
    .first()
    .waitFor()
  await shot('01-cancel')
  await canceled()
  await page
    .getByText(/已停止/)
    .first()
    .waitFor()
  await restart(hash)
  await submit('查刚才选定的颜色。', [{ text: '已根据原方案重新核对。', usage: usage(2000) }])
  assert.match(read(), /PALETTE_191/)
  assert.doesNotMatch(read(), /NEVER_USE_CANCELED|UNCOMMITTED_191/)
  await submit(
    '再更新一次说明。',
    [{ text: '需要整理。', usage: usage(238000) }, { httpError: 400 }],
    true,
  )
  await btn('发送').waitFor({ timeout: 30000 })
  await page
    .getByText(/压缩未完成|未完成|请求失败|模型.*错误|拒绝/)
    .first()
    .waitFor()
  await shot('02-failed')
  const count = models.length
  await submit('重新整理。', [
    // An unsuccessful post-turn compact is retried before the next prompt.
    { text: 'COMPACT_RUNTIME_ONLY_191', usage: usage(2000) },
    { text: '保留蓝绿。PUBLIC_NEW_191', usage: usage(2500) },
  ])
  assert.equal(models.length, count + 2)
  const retry = JSON.parse(
    readFileSync(join(local(info.home), 'request-' + models[count].n + '.json'), 'utf8'),
  )
  assert.doesNotMatch(JSON.stringify(retry.input), /重新整理。/)
  assert.match(JSON.stringify(retry.input), /next LLM|summar/i)
  assert.match(read(), /重新整理。/)
  assert.match(read(), /COMPACT_RUNTIME_ONLY_191/)
  await submit('继续核对。', [{ text: '没有重复整理。', usage: usage(2450) }])
  assert.match(read(), /COMPACT_RUNTIME_ONLY_191/)
  await restart(hash)
  await submit('重新核对之前的决定。', [{ text: '保持最初的配色要求。', usage: usage(2800) }])
  assert.equal(models.length, count + 4)
  assert.equal(read().split('PALETTE_191').length - 1, 1)
  assert.equal(read().split('PUBLIC_NEW_191').length - 1, 1)
  assert.doesNotMatch(
    read(),
    /COMPACT_RUNTIME_ONLY|NEVER_USE_CANCELED|PROVIDER_BODY_MUST_STAY_LOCAL|UNCOMMITTED_191/,
  )
  const meter = page.locator('.window-meter')
  await meter.getByRole('progressbar').hover()
  await meter
    .getByRole('tooltip')
    .getByText(/已用约/)
    .waitFor()
  assert.doesNotMatch(await meter.textContent(), /模型|压缩|用量报告/)
  await shot('03-retry-cold')
  console.log(
    'native compression cancel/failed request/retry, no uncommitted or runtime summary on cold reconstruction',
  )
})

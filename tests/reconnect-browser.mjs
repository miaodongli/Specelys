import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { run, local, tool } from './browser-driver.mjs'
const usage = (total) => ({
  input_tokens: total - 20,
  input_tokens_details: { cached_tokens: 8800 },
  output_tokens: 20,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: total,
})

await run(
  async ({ page, btn, shot, models, submit, connect, wait, send, info, network, restart }) => {
    await connect('OpenAI API')
    const waitReady = () => page.getByRole('button', { name: '发送', exact: true }).waitFor()
    const details = page.locator('.window-meter')
    const model = details.locator('.model-meter')
    const value = () => details.locator('summary [role=progressbar]').getAttribute('aria-valuenow')
    const request = () =>
      JSON.parse(
        readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
      )
    await submit('本轮目标画一幅松林小景。不要导出。', [
      tool('research', { action: 'list' }),
      { text: '先调整中景 PLAN_CEDAR_191，之后处理右侧。', usage: usage(35840) },
    ])
    await details.locator('summary').click()
    await model.getByText(/35,840/).waitFor()
    await details.getByText(/已核验的 1 轮/).waitFor()
    const logical = await value()
    assert(Number(logical) > 0 && Number(logical) < 1)
    const hash = new URL(page.url()).hash
    await shot('01-original')
    await page.reload()
    await page.getByText(/PLAN_CEDAR/).waitFor()
    await waitReady()
    await details.locator('summary').click()
    await model.getByText(/35,840/).waitFor()
    await details.getByText(/已核验的 1 轮/).waitFor()
    assert.equal(await value(), logical)
    await details.locator('summary').click()
    await submit('继续刚才的方案。', [{ text: '已收到接续请求。', usage: usage(12159) }])
    const input = JSON.stringify(request().input)
    assert.equal(input.split('PLAN_CEDAR_191').length - 1, 1)
    assert.doesNotMatch(input, /function_call_output/)
    await details.locator('summary').click()
    await model.getByText(/12,159/).waitFor()
    await details.getByText(/已核验的 2 轮/).waitFor()
    assert(Number(await value()) > Number(logical))
    await shot('02-rebuilt')
    await details.locator('summary').click()
    await restart(hash)
    await page.getByText('已收到接续请求。').waitFor()
    await submit('重启后核对上一轮。', [{ text: '记录已核对。', usage: usage(12891) }])
    assert.match(JSON.stringify(request().input), /PLAN_CEDAR_191/)
    const count = models.length
    page.on('dialog', async (d) => {
      assert.equal(d.type(), 'beforeunload')
      await d.accept()
    })
    await submit(
      '刷新中接续当前这次回答。',
      [{ text: '这是原请求的最终回复 RESUME_191', hold: true, usage: usage(13000) }],
      true,
    )
    await wait('hold')
    const joined = page.waitForResponse((res) => res.url().endsWith('/api/agent/resume'), {
      timeout: 6500,
    })
    await page.reload()
    assert.equal((await joined).status(), 200)
    send({ release: true })
    await page
      .getByText(/RESUME_191/)
      .first()
      .waitFor()
    assert.equal(await page.locator('.msg.agent', { hasText: 'RESUME_191' }).count(), 1)
    assert.equal(models.length, count + 1)
    assert.equal(network.filter((r) => r[1] === '/api/agent/resume' && r[2] === 200).length, 1)
    await shot('03-joined')
    await page.reload()
    await page
      .getByText(/RESUME_191/)
      .first()
      .waitFor()
    await submit('下一步。', [{ text: '最后一步。', usage: usage(13500) }])
    assert.equal(JSON.stringify(request().input).split('RESUME_191').length - 1, 1)
    console.log(
      'Independent model vs window counts, cold restart, one text reconnect, no duplicate request or replay.',
    )
  },
)

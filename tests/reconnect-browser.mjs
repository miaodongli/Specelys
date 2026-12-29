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
    const value = () => details.getByRole('progressbar').getAttribute('aria-valuenow')
    const after = async (previous = 0) => {
      await page.waitForFunction(
        (n) =>
          Number(
            document.querySelector('[aria-label="窗口有效上下文"]')?.getAttribute('aria-valuenow'),
          ) > n,
        Number(previous),
      )
      assert.equal(await details.getByRole('progressbar').count(), 1)
      assert.doesNotMatch(await details.textContent(), /模型|35,840|12,159/)
    }
    const request = () =>
      JSON.parse(
        readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
      )
    await submit('本轮目标画一幅松林小景。不要导出。', [
      tool('research', { action: 'list' }),
      { text: '先调整中景 PLAN_CEDAR_191，之后处理右侧。', usage: usage(35840) },
    ])
    await after()
    const logical = await value()
    assert(Number(logical) > 0 && Number(logical) < 1)
    const hash = new URL(page.url()).hash
    await shot('01-original')
    await page.reload()
    await page.getByText(/PLAN_CEDAR/).waitFor()
    await waitReady()
    await after()
    assert.equal(await value(), logical)
    await submit('继续刚才的方案。', [{ text: '已收到接续请求。', usage: usage(12159) }])
    const input = JSON.stringify(request().input)
    assert.equal(input.split('PLAN_CEDAR_191').length - 1, 1)
    assert.doesNotMatch(input, /function_call_output/)
    await after(logical)
    const second = await value()
    assert(Number(second) > Number(logical))
    await shot('02-rebuilt')
    await restart(hash)
    await page.getByText('已收到接续请求。').waitFor()
    await submit('重启后核对上一轮。', [{ text: '记录已核对。', usage: usage(12891) }])
    assert.match(JSON.stringify(request().input), /PLAN_CEDAR_191/)
    await after(second)
    const cached = await value()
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
    await after()
    assert.equal(await value(), cached, '重新接回文字流时仍可冷读已提交历史')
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

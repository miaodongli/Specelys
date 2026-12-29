// A page reload after a successful plugin call cannot replay the mutation,
// inherit a pending approval, or treat a future answer as already delivered.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { run, local, call } from './browser-driver.mjs'
await run(
  async ({ page, btn, connect, submit, shot, wait, send, info, models, restart, network }) => {
    const request = () =>
      JSON.parse(
        readFileSync(join(local(info.home), 'request-' + models.at(-1).n + '.json'), 'utf8'),
      )
    const last = () =>
      JSON.parse(
        request()
          .input.filter((x) => x.role === 'user')
          .at(-1)
          .content.at(-1).text,
      )
    const arrows = page
      .frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
      .locator('g[data-id]')
    const editor = page.getByRole('textbox', { name: '给 Agent 发送消息' })
    await connect('OpenAI API')
    await btn('插件').click()
    await btn('Arrow Lab').click()
    await btn('安装').click()
    await btn('安装并启用').click()
    await btn('打开工作台').click()
    await btn('展开 Agent').click()
    await submit('先想好方案。', [{ text: '在左边加一行。PRIOR_191' }])
    const hash = new URL(page.url()).hash
    const total = models.length
    const goal = '新任务，增加一条箭头，等我确认。CHECKPOINT_191'
    await submit(
      goal,
      [
        call('arrows', 'add', { from: [40, 40], to: [260, 190] }),
        { text: 'NEVER_FINISHED_191', hold: true },
      ],
      true,
    )
    await wait('hold')
    await arrows.first().waitFor()
    await page
      .locator('.draft-status')
      .filter({ hasText: /本机草稿/ })
      .waitFor()
    assert.equal(models.length, total + 2)
    page.on('dialog', async (d) => {
      assert.equal(d.type(), 'beforeunload')
      await d.accept()
    })
    await page.reload()
    await arrows.first().waitFor()
    await page
      .getByText(/上一轮已断开|上一轮未完成|工作台已重新加载/)
      .first()
      .waitFor()
    send({ release: true })
    await btn('发送').waitFor()
    assert.equal(await arrows.count(), 1)
    assert.equal(await editor.inputValue(), '')
    assert.equal(models.length, total + 2)
    assert.equal(network.filter((r) => r[1] === '/api/agent/resume').length, 1)
    await shot('01-operation-interrupted')
    await submit('只核对这条操作是否完成，别再画。', [{ text: '已核对中断的操作。' }])
    const ctx = last().context
    assert.match(JSON.stringify(request().input), /PRIOR_191/)
    assert.doesNotMatch(
      JSON.stringify(request().input),
      /NEVER_FINISHED_191|function_call|\.blob|documentKey|data:application/,
    )
    assert.equal(ctx.interruption.state, 'verify')
    assert.equal(ctx.interruption.completed, 1)
    assert.equal(ctx.interruption.unconfirmed, false)
    assert.equal(ctx.interruption.request, goal)
    assert.equal(ctx.task.lastSuccess.validity, 'unavailable')
    assert.equal(await arrows.count(), 1)
    assert.equal(models.length, total + 3)
    await restart(hash)
    await submit('继续刚才的复核。', [{ text: '回到同一个窗口。' }])
    assert.equal(last().context.interruption, undefined)
    assert.match(JSON.stringify(request().input), /CHECKPOINT_191/)
    assert.doesNotMatch(JSON.stringify(request().input), /NEVER_FINISHED_191|function_call/)
    console.log(
      'interrupted after acknowledged plugin edit: one verified receipt, one editable object and no replay',
    )
  },
)

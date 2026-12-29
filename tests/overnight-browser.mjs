// SPS_LONG_IDLE=1 runs the production 600s expiry plus the 15s sweep.
// The short variant is a smoke test and never claims an idle timeout.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { run, tool, call, button, local } from './browser-driver.mjs'
const long = process.env.SPS_LONG_IDLE === '1'
await run(
  async ({ page, project, connect, btn, shot, models, submit, restart, info, wait, send }) => {
    const home = local(info.home)
    const request = () =>
      JSON.parse(readFileSync(join(home, 'request-' + models.at(-1).n + '.json'), 'utf8'))
    const wire = () => JSON.stringify(request().input)
    const cores = async () => {
      send({ cores: true })
      return (await wait('cores')).ids
    }
    const openRecords = async () => {
      await btn('本对话研究记录').click()
      const box = page.getByRole('dialog', { name: '研究记录' })
      await button(box, '本对话').waitFor()
      return (name) => button(box, name).click()
    }
    await project()
    await connect('OpenAI API')
    await btn('插件').click()
    await btn('Arrow Lab').click()
    await btn('安装').click()
    await btn('安装并启用').click()
    await btn('打开工作台').waitFor()
    await btn('工作台').click()
    await btn('打开项目工作台 lab').click()
    await btn('Arrow Lab').click()
    await btn('展开 Agent').click()
    const add = (i) => call('arrows', 'add', { from: [70, 15 + i * 19], to: [320, 25 + i * 19] })
    await submit('画一页对照箭头，预留右边的图例空白。只做工作台编辑。', [
      tool('research', { action: 'list' }),
      { text: '按行排列，右侧留白。PLAN_STACK_191' },
    ])
    assert.equal(JSON.parse(models.at(-1).receipt).items.length, 0)
    await submit('继续', [add(1), { text: '已画好第一行。ROW_1_END' }])
    assert.match(wire(), /PLAN_STACK_191/)
    const doc = page.frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
    await doc.locator('g[data-id]').first().waitFor()
    for (let i = 2; i <= 19; i++) {
      await submit('延续方案，再添加第 ' + i + ' 行。', [
        add(i),
        { text: '完成本行。ROW_' + i + '_END' },
      ])
      assert(JSON.parse(models.at(-1).receipt).ok)
    }
    assert.equal(await doc.locator('g[data-id]').count(), 19)
    const ids = await cores()
    console.log('20 turns complete, Core', ids)
    assert.equal(ids.length, 1)
    const hash = new URL(page.url()).hash
    let f = await openRecords()
    await f('本对话')
    await f('补充记录')
    await page.getByLabel('研究陈述').fill('检查对齐方式 NOTE_GRID_191')
    await f('保存记录')
    await page
      .getByText(/NOTE_GRID_191/)
      .first()
      .waitFor()
    await f('关闭')
    await submit('核对本对话备注。', [
      tool('research', { action: 'list' }),
      { text: '已核对笔记。DEPENDENT_191' },
    ])
    assert.match(models.at(-1).receipt, /NOTE_GRID_191/)
    assert.deepEqual(await cores(), ids)
    f = await openRecords()
    await f('课题与任务')
    await f('停用本对话记忆')
    await btn('启用本对话记忆').waitFor()
    await f('关闭')
    await submit('按之前方案继续讨论，暂时不要改图。', [{ text: '右侧保留空白。NEXT_STEP_191' }])
    function check() {
      const input = wire()
      assert.doesNotMatch(
        input,
        /NOTE_GRID_191|DEPENDENT_191|function_call|sps-local-fixture|recovery-v1/,
      )
      assert(!request().tools.some((t) => t.name === 'research'))
      for (const word of [
        'PLAN_STACK_191',
        ...Array.from({ length: 19 }, (_, i) => 'ROW_' + (i + 1) + '_END'),
      ])
        assert.equal(input.split(word).length - 1, 1, word)
    }
    check()
    const prior = await cores()
    assert.equal(prior.length, 1)
    await shot('01-stacked')
    if (long) {
      const start = Date.now()
      console.log('real idle starts', new Date(start).toISOString(), 'PID and start tick', prior)
      await delay(620000)
      assert.deepEqual(await cores(), [])
      console.log('idle complete', Date.now() - start, 'ms, no Core remains')
      const sent = models.length
      await submit('继续', [{ text: '在原计划基础上继续。RETURNED_191' }])
      assert.equal(models.length, sent + 1)
      check()
      assert.match(wire(), /NEXT_STEP_191/)
      const fresh = await cores()
      console.log('real rebuild', fresh)
      assert.equal(fresh.length, 1)
      assert.notDeepEqual(fresh, prior)
      assert.equal(await doc.locator('g[data-id]').count(), 19)
      await shot('02-after-idle')
    }
    const updated = await restart(hash, { newBrowser: true, yesterday: true })
    await updated.page
      .getByText(/NEXT_STEP_191/)
      .first()
      .waitFor()
    await submit('新任务，只写说明，不再改画。', [{ text: '改成说明文。NEW_GOAL_191' }])
    check()
    assert.match(wire(), /NEXT_STEP_191/)
    await submit('继续', [{ text: '将图例留白写入说明。' }])
    const prompt = JSON.parse(
      request()
        .input.filter((x) => x.role === 'user')
        .at(-1)
        .content.at(-1).text,
    )
    assert.equal(prompt.context.task.initialRequest, '新任务，只写说明，不再改画。')
    assert.equal(prompt.context.task.completed, 0)
    await btn('工作台').click()
    await btn('恢复草稿 lab · Arrow Lab').click()
    const board = updated.page.frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
    await board.locator('g[data-id]').first().waitFor()
    assert.equal(await board.locator('g[data-id]').count(), 19)
    await shot('03-next-day')
    console.log(
      'history 20/20, manual note did not reset Core, disabled research excluded, new browser and SPS process, simulated next day, draft intact. Real timeout:',
      long,
    )
  },
)

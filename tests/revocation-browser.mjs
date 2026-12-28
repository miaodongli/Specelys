// Installed service and two ordinary Chrome tabs. The mock provider deliberately
// holds a continuation after it has seen a synthetic, explicitly granted scalar.
import { run, button, tool, local } from './browser-driver.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await run(
  async ({ page, ctx, btn, project, connect, submit, models, info, visit, wait, send, shot }) => {
    await project()
    await connect()
    const field = '合成变化率 = 47.136 %'
    const packet = (n) => readFileSync(join(local(info.home), 'request-' + n + '.json'), 'utf8')
    const box = page.getByRole('dialog', { name: '研究记录' })
    const add = async () => {
      await btn('研究记录').click()
      await btn('补充记录').click()
      await box.getByLabel('类别').selectOption('field')
      await box.getByLabel('研究陈述').fill(field)
      await btn('保存记录').click()
      await box.getByText(field, { exact: true }).waitFor()
    }
    await add()
    await btn('关闭').click()
    await submit('核对是否可以发现一项本地记录。', [
      tool('research', { action: 'list' }),
      { text: '已核对可见范围。' },
    ])
    assert.equal(JSON.parse(models.at(-1).receipt).items.length, 0)
    assert.ok(!packet(1).includes('47.136') && !packet(2).includes('47.136'))
    await btn('研究记录').click()
    await box.getByText(field, { exact: true }).click()
    await btn('授权').click()
    await box.getByLabel(/允许谁使用/).selectOption({ label: 'lab' })
    await box.getByLabel('使用范围').selectOption('read')
    await btn('确认授权').click()
    await btn('撤回授权').waitFor()
    const other = await ctx.newPage()
    await visit(other)
    await button(other, '在lab中新建对话').click()
    await other.getByRole('heading', { name: /我们要在 lab/ }).waitFor()
    const ask = async (text, queue) => {
      send({ queue })
      await wait('queued')
      await other.getByRole('textbox', { name: '给 Agent 发送消息' }).fill(text)
      await button(other, '发送').click()
    }
    await ask('看看获准记录的目录。', [
      tool('research', { action: 'list' }),
      { text: '已发现获准编号。' },
    ])
    await other.getByText('已发现获准编号。', { exact: true }).waitFor()
    const [item] = JSON.parse(models.at(-1).receipt).items
    assert.ok(item.id && item.kind === 'field' && item.access === 'read' && !item.text)
    assert.ok(!packet(4).includes('47.136'))
    await ask('读取该单项派生字段。', [
      tool('research', { action: 'get', id: item.id }),
      { text: 'LATE_AFTER_REVOKE', hold: true },
    ])
    const hold = await wait('hold')
    assert.ok(packet(hold.n).includes('47.136'))
    await button(other, '停止').waitFor()
    await btn('撤回授权').click()
    await btn('撤回授权').waitFor({ state: 'hidden' })
    await button(other, '发送').waitFor()
    send({ release: true })
    await other.getByText('研究记录或授权已更新，本轮已停止。', { exact: true }).waitFor()
    assert.doesNotMatch(await other.locator('body').innerText(), /本机服务的连接中断/)
    assert.equal(await other.getByText('LATE_AFTER_REVOKE').count(), 0)
    await shot('01-stopped', other)
    await ask('权限改变后独立核验。', [
      tool('research', { action: 'get', id: item.id }),
      { text: '已确认无权读取。' },
    ])
    await other.getByText('已确认无权读取。', { exact: true }).waitFor()
    assert.equal(JSON.parse(models.at(-1).receipt).code, 'not_available')
    for (const n of [hold.n + 1, hold.n + 2]) {
      const raw = packet(n)
      for (const token of ['47.136', 'LATE_AFTER_REVOKE', '读取该单项派生字段', '已发现获准编号'])
        assert.ok(!raw.includes(token), token)
    }
    await shot('02-revoked', other)
    await other.close()
    console.log(
      'PASS local scalar withheld, project read on demand only, live second tab cancelled and restricted field absent on retry',
    )
  },
)

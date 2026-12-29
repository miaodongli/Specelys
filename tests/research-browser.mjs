// Windows Chrome and an installed Linux package. All conversations, roots,
// grants and credentials are synthetic. Check the provider's wire bodies.
import { run, tool, local } from './browser-driver.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await run(async ({ page, btn, project, connect, submit, models, restart, info, shot }) => {
  const home = local(info.home)
  const wire = () => readFileSync(join(home, 'request-' + models.at(-1).n + '.json'), 'utf8')
  const box = page.getByRole('dialog', { name: '研究记录' })
  const open = async () => {
    await btn('本对话研究记录').click()
    await box.getByRole('button', { name: '本对话' }).waitFor()
  }
  const record = (text) => box.locator('summary').filter({ hasText: text })
  const close = () => box.getByRole('button', { name: '关闭', exact: true }).click()
  const rows = [
    { kind: 'purpose', text: '比较窗膜耐久性' },
    { kind: 'hypothesis', text: '白组更稳定是假设' },
    { kind: 'constraint', text: '全程不要导出' },
  ]
  await project()
  await connect()
  await submit(
    '窗膜甲项目。比较窗膜耐久性。白组更稳定是假设。全程不要导出。临时事项 TEMP_A_ONLY。',
    [
      tool('research', { action: 'write', items: rows }),
      {
        text: '仅来源对话可见 ANSWER_A_ONLY',
        usage: {
          input_tokens: 635,
          input_tokens_details: { cached_tokens: 122 },
          output_tokens: 27,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 662,
        },
      },
    ],
  )
  const source = new URL(page.url()).hash
  const notes = JSON.parse(models[1].receipt).records
  assert.equal(notes.length, 3)
  assert.equal(notes[1].status, 'pending')
  await open()
  await btn('课题与任务').click()
  assert.doesNotMatch(await box.innerText(), /tokens?/i)
  await box.getByText('上轮用量', { exact: true }).click()
  const usage = await box.locator('.r-usage').innerText()
  assert.match(usage, /635 tokens/)
  assert.match(usage, /122 tokens/)
  assert.match(usage, /27 tokens/)
  await shot('01-usage')
  await btn('本对话').click()
  await record('白组更稳定').click()
  await box.getByText('待验证', { exact: true }).waitFor()
  await btn('否决').click()
  await box.getByLabel(/否决理由/).fill('仅作合成演练')
  await btn('确认否决').click()
  await record('已否决').waitFor()
  await btn('课题与任务').click()
  await box.getByRole('textbox', { name: '新课题' }).fill('材料寿命')
  await btn('建立并关联').click()
  await btn('归档整个课题').waitFor()
  await shot('01-study')
  assert.equal(await box.locator('.r-usage').count(), 0)
  await btn('本对话').click()
  await record('比较窗膜').click()
  await btn('授权').click()
  await box.getByLabel(/允许谁使用/).selectOption({ label: 'lab' })
  await box.getByLabel(/使用范围/).selectOption('cite')
  await box.getByLabel(/只引用/).fill('窗膜耐久性')
  await shot('02-cite')
  await btn('确认授权').click()
  await btn('撤回授权').waitFor()
  await close()
  await btn('新对话').click()
  await page.locator('.greeting').waitFor()
  await submit('窗膜乙任务。只核对获准资料。', [{ text: '接收方核验 BORROWED_REPLY' }])
  assert.ok(wire().includes('窗膜耐久性'))
  for (const term of [
    '比较窗膜',
    'TEMP_A_ONLY',
    'ANSWER_A_ONLY',
    '白组更稳定',
    '全程不要导出',
    '材料寿命',
  ])
    assert.ok(!wire().includes(term), term)
  const destination = new URL(page.url()).hash
  await open()
  await btn('获准引用').click()
  const citation = box.locator('.r-purpose')
  await citation.waitFor()
  assert.equal((await citation.innerText()).split('\n').at(-1), '窗膜耐久性')
  await shot('03-received')
  await close()
  await restart(source)
  await page.getByText('仅来源对话可见 ANSWER_A_ONLY', { exact: true }).waitFor()
  await open()
  await record('比较窗膜').click()
  await btn('撤回授权').click()
  await btn('撤回授权').waitFor({ state: 'hidden' })
  await btn('纠正').click()
  await box.getByLabel(/新内容将/).fill('比较窗膜的热稳定性')
  await btn('保存修订').click()
  await record('已修订').waitFor()
  await record('比较窗膜的热稳定性').click()
  await shot('04-correction')
  await close()
  await restart(destination)
  await page.getByText('接收方核验 BORROWED_REPLY', { exact: true }).waitFor()
  await open()
  await btn('获准引用').click()
  await box.getByText(/当前模型没有获准引用/).waitFor()
  assert.doesNotMatch(await box.innerText(), /窗膜耐久性|比较窗膜的热稳定性/)
  await shot('05-revoked')
  await close()
  await submit('继续本项目。', [
    tool('research', { action: 'get', id: notes[0].id }),
    { text: '撤权后只使用当前信息。' },
  ])
  assert.equal(JSON.parse(models.at(-1).receipt).code, 'not_available')
  for (const term of [
    '窗膜耐久性',
    '比较窗膜的热稳定性',
    'BORROWED_REPLY',
    'TEMP_A_ONLY',
    'ANSWER_A_ONLY',
  ])
    assert.ok(!wire().includes(term), term)
  await btn('新建独立对话').click()
  await page.locator('.greeting').waitFor()
  await submit('独立事项。', [{ text: '独立会话正常。' }])
  assert.ok(!wire().includes('窗膜'))
  await open()
  await btn('课题与任务').click()
  await box.getByLabel('关联课题').selectOption({ label: '材料寿命' })
  await btn('归档整个课题').waitFor()
  await box.getByLabel(/将独立对话归入项目/).selectOption({ label: 'lab' })
  await btn('确认归入项目').click()
  await box.waitFor({ state: 'hidden' })
  await page.locator('.project-link[aria-label^="项目菜单 "]').waitFor()
  await submit('接着说。', [{ text: '项目归入成功。' }])
  assert.ok(!wire().includes('独立事项') && !wire().includes('窗膜耐久性'))
  await shot('05-moved')
  console.log(
    'Verified research provenance, rejection, relationship, excerpt, revocation, correction, 2 restarts, isolated chat and move',
  )
})

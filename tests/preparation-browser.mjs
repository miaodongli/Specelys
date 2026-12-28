// Installed SPS, Windows Chrome, isolated Ubuntu HOME, only a loopback provider.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, unlinkSync, readFileSync } from 'node:fs'
import { run, local, tool } from './browser-driver.mjs'

await run(async ({ page, info, btn, project, connect, send, wait, submit, models, shot }) => {
  const input = page.getByRole('textbox', { name: '给 Agent 发送消息' })
  const ask = async (text) => {
    await input.fill(text)
    await btn('发送').click()
  }
  await project()
  await connect('OpenAI API')
  const root = local(info.project)
  const marker = join(root, 'pyvenv.cfg')
  writeFileSync(marker, 'home = fixture', { flag: 'wx' })
  await ask('准备失败演练')
  await page.getByText(/项目文件准备失败/).waitFor()
  await btn('发送').waitFor()
  await shot('01-preparation-error')
  assert.equal(models.length, 0)
  unlinkSync(marker)

  send({ preparation: 'slow' })
  await wait('prepared')
  const start = performance.now()
  await ask('这个文件夹里都有什么呢？')
  const status = page.getByText('正在准备项目文件', { exact: true })
  await status.waitFor({ timeout: 12000 })
  const labelMs = Math.round(performance.now() - start)
  assert.ok(labelMs >= 400)
  await shot('02-preparing')
  const stopStart = performance.now()
  await btn('停止').click({ timeout: 4000 })
  await page.getByText('本次操作已停止。', { exact: true }).waitFor()
  await btn('发送').waitFor()
  const stopMs = Math.round(performance.now() - stopStart)
  assert.ok(stopMs < 3000)
  assert.equal(await status.count(), 0)
  assert.equal(models.length, 0)
  await shot('03-stopped')

  send({ preparation: 'exclude' })
  await wait('prepared')
  await page.route('**/api/agent', (route) => route.abort('connectionfailed'), { times: 1 })
  await ask('本机服务断线演练')
  await page.getByText(/与 SPS 本机服务的连接中断/).waitFor()
  await btn('发送').waitFor()
  assert.equal(models.length, 0)
  await shot('04-local')

  send({ queue: [{ httpError: 400 }] })
  await wait('queued')
  await ask('供应商拒绝请求演练')
  await page.getByText(/供应商拒绝了请求.*请求格式/).waitFor({ timeout: 30000 })
  await btn('发送').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /PROVIDER_BODY_MUST_STAY_LOCAL/)
  await shot('05-provider')
  assert.equal(models.length, 1)
  await submit('这个文件夹里都有什么呢？', [
    tool('exec_command', {
      cmd: 'ls -a; test -f source.txt && test ! -e local && test ! -e raw.vms && test ! -e ordinary.md && test ! -e escaped.md && test ! -e node_modules && echo SAFE_VIEW',
    }),
    { text: '已完成目录复核。' },
  ])
  assert.equal(models.length, 3)
  assert.match(models.at(-1).receipt, /SAFE_VIEW/)
  assert.doesNotMatch(models.at(-1).receipt, /raw\.vms|ordinary\.md|escaped\.md|node_modules/)
  for (const { n } of models) {
    const raw = readFileSync(join(local(info.home), 'request-' + n + '.json'), 'utf8')
    assert.doesNotMatch(
      raw,
      /SCIENCE_NEVER_VISIBLE|DEPENDENCY_NEVER_VISIBLE|PROVIDER_BODY_MUST_STAY_LOCAL|正在准备项目文件/,
    )
  }
  await shot('06-recovered')
  send({ offline: true })
  await wait('offline')
  await ask('模型网络断线演练')
  await page.getByText(/连接模型服务失败或响应中断/).waitFor({ timeout: 90000 })
  await btn('发送').waitFor()
  await shot('07-model-offline')
  console.log(
    JSON.stringify({
      labelMs,
      stopMs,
      requestsOnStop: 0,
      model: models.at(-1).model,
      protected: true,
    }),
  )
})

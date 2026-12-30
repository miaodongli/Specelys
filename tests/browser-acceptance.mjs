// Windows Chrome + Ubuntu or native installation. Only the model API is loopback.
import { run, local, tool, discover } from './browser-driver.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
await run(async ({ page, btn, info, project, connect, submit, shot, models, restart }) => {
  await btn('折叠侧栏').click()
  await btn('展开侧栏').click()
  await btn('插件').click()
  await btn('导入离线包').waitFor()
  assert.equal(await page.locator('[data-plugin]').count(), 0)
  await shot('01-clean-market')
  await btn('返回').click()
  const dir = local(info.project)
  const payload =
    'VAMAS Surface Chemical Analysis Standard Data Transfer Format 1988 May 4\n' +
    crypto.randomUUID()
  writeFileSync(join(dir, 'original.vms'), payload, { flag: 'wx' })
  await project()
  await connect()
  await btn('选择模型').click()
  await page.getByRole('slider', { name: '推理强度' }).press('End')
  await page.keyboard.press('Escape')
  const direct = process.env.SPS_NATIVE === '1' && process.platform !== 'linux'
  const read = direct && process.platform === 'win32' ? 'type' : 'cat'
  const guard =
    read === 'type' ? '(if exist original.vms exit /b 13) & ' : 'test ! -e original.vms && '
  await submit('检查当前插件，把 source.txt 的内容复制到 note.txt 并核对。', [
    discover(),
    tool(direct ? 'workspace_command' : 'exec_command', {
      cmd: guard + read + ' source.txt > note.txt && ' + read + ' note.txt',
    }),
    { text: '已完成本机读写检查。' },
  ])
  assert.deepEqual(JSON.parse(models[1].receipt).data, [])
  assert.equal(models[0].effort, 'max')
  assert.ok(models[2].receipt.includes('SPS FILE'))
  const expected = [
    ...(direct ? [] : ['apply_patch', 'exec_command']),
    'plugin_call',
    'plugin_discover',
    'plugin_inspect',
    'plugin_install',
    'plugin_manage',
    'plugin_search',
    'research',
    'resource_access',
    ...(direct ? [] : ['view_image']),
    'window_task',
    ...(direct ? ['workspace_command'] : ['write_stdin']),
  ].sort()
  for (const model of models) assert.deepEqual([...model.tools].sort(), expected)
  assert.deepEqual(JSON.parse(models[0].input.at(-1)[0].text).workbench, { plugins: [] })
  assert.equal(readFileSync(join(dir, 'original.vms'), 'utf8'), payload)
  for (const { n } of models) {
    const sent = readFileSync(join(local(info.home), 'request-' + n + '.json'), 'utf8')
    assert(!sent.includes(payload.split('\n')[1]), 'protected marker in provider input')
  }
  assert.equal(
    readFileSync(join(dir, 'source.txt'), 'utf8'),
    readFileSync(join(dir, 'note.txt'), 'utf8'),
  )
  assert.deepEqual(readdirSync(dir).sort(), ['note.txt', 'original.vms', 'results', 'source.txt'])
  const hash = new URL(page.url()).hash
  assert.ok(!(await page.locator('.command summary').isVisible()))
  assert.equal(await page.locator('.msg.agent > strong').count(), 0)
  await page.locator('.turn-activity > summary').click()
  await page.locator('.command summary').click()
  await shot('02-shell')
  await btn('新对话').click()
  await page.locator('.greeting').waitFor()
  assert.equal(await page.locator('.independent .thread-item').count(), 0)
  await page.locator('.thread-item').first().click()
  await page.getByText('已完成本机读写检查。', { exact: true }).waitFor()
  await connect('OpenAI API')
  await submit('只回答第二条消息。', [{ text: '独立模型切换通过。' }])
  assert.equal(models.at(-1).model, 'gpt-5.4-mini')
  const replay = readFileSync(
    join(local(info.home), 'request-' + models.at(-1).n + '.json'),
    'utf8',
  )
  assert.match(replay, /source\.txt/)
  assert.match(replay, /已完成本机读写检查/)
  assert.doesNotMatch(replay, /SPS FILE|function_call_output|(?:cat|type) source\.txt/)
  await restart(hash)
  await page.getByText('独立模型切换通过。', { exact: true }).waitFor()
  await btn('选择模型').click()
  const picker = page.locator('.picker-popup')
  assert.equal(await picker.locator('.provider-option').count(), 2)
  assert.equal(await picker.locator('.model-option').count(), 0)
  await picker.getByRole('button', { name: 'DeepSeek API' }).click()
  assert.equal(await picker.locator('[data-model^="gpt-"]').count(), 0)
  await page.locator('.model-option[data-model="deepseek-flash"]').waitFor()
  await shot('03-chat')
})

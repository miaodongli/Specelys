// Windows Chrome + the installed Ubuntu service. These files and the provider
// live entirely in browser-fixture's disposable HOME.
import { run, local, tool } from './browser-driver.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

await run(async ({ info, project, connect, submit, models, btn, page }) => {
  const dir = local(info.project)
  const home = local(info.home)
  const put = (file, text) => writeFileSync(join(dir, file), text, { flag: 'wx' })
  const read = (file) => readFileSync(join(dir, file), 'utf8')
  const marker = randomUUID()
  const sensitive = {
    'spectrum.csv': 'Wavenumber (cm-1),Absorbance\n4000,0.917283641\n400,0.672819432\n',
    'unknown.csv': 'X,Y\n1,0.392817465\n2,0.182734659\n',
    'signal.vms':
      'VAMAS Surface Chemical Analysis Standard Data Transfer Format 1988 May 4\n' + marker,
  }
  for (const [file, text] of Object.entries(sensitive)) put(file, text)
  put('readme.md', '# ordinary document\n')
  put('example.py', 'print("CODE_OK", sum(n*n for n in range(1, 101)))\n')
  const original = read('source.txt')
  await project()
  await connect()
  if (process.env.SPS_CHECK_AUTONOMOUS === '1') {
    await btn('权限模式 · 自动审批').click()
    await page.getByRole('button', { name: /^自主执行 在已委托范围内连续操作/ }).click()
    await btn('权限模式 · 自主执行').waitFor()
    console.log('Verified autonomous mode in this isolated project.')
  }
  const cmd = [
    'set -eu',
    'for p in spectrum.csv unknown.csv signal.vms; do test ! -e "$p" || exit 8; done',
    'echo DATA_BLOCKED',
    'cat source.txt readme.md',
    'python3 example.py',
    'echo TEXT_EDIT_OK >> source.txt',
    'echo MD_EDIT_OK >> readme.md',
    'echo \'print("CODE_EDIT_OK")\' >> example.py',
    'python3 example.py',
  ].join('\n')
  await submit(
    '请在同一项目核实普通代码、文本和 Markdown 的读写与运行权限。',
    [tool('exec_command', { cmd }), { text: '共存检查完成。' }],
    true,
  )
  await page.getByRole('group', { name: '待审批' }).filter({ hasText: '替换项目文件' }).waitFor()
  await btn('允许一次').click()
  await page.locator('.msg.agent').filter({ hasText: '共存检查完成。' }).waitFor()
  assert.equal(models.length, 2)
  const output = models.at(-1).receipt
  for (const expected of [
    'DATA_BLOCKED',
    original,
    '# ordinary document',
    'CODE_OK 338350',
    'CODE_EDIT_OK',
    'Process exited with code 0',
  ])
    assert.ok(output.includes(expected), expected)
  assert.equal(read('source.txt'), original + 'TEXT_EDIT_OK\n')
  assert.equal(read('readme.md'), '# ordinary document\nMD_EDIT_OK\n')
  assert.match(read('example.py'), /print\("CODE_EDIT_OK"\)/)
  for (const [file, text] of Object.entries(sensitive)) assert.equal(read(file), text)
  const forbidden = [
    marker,
    'Wavenumber (cm-1),Absorbance',
    'VAMAS Surface Chemical Analysis',
    '0.917283641',
    '0.672819432',
    '0.392817465',
    '0.182734659',
  ]
  for (const { n } of models) {
    const raw = readFileSync(join(home, 'request-' + n + '.json'), 'utf8')
    for (const value of forbidden)
      assert.ok(!raw.includes(value), 'protected field in request ' + n)
  }
  console.log(
    'Mixed directory: 3 protected originals unchanged and absent from /work, 3 ordinary files edited, Python ran twice, 0 marker hits',
  )
})

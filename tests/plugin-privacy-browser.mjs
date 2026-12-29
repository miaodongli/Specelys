// External-plugin integration only. Point SPS_CATALOG at the vetted local
// test packages. This fixture generates both spectra and records only loopback
// traffic in a fresh HOME. No account, lab project or provider is needed.
import { run, local, call, discover, tool } from './browser-driver.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'

assert.ok(process.env.SPS_CATALOG, '需要带有两种测试插件的本机目录')
await run(async ({ page, btn, info, project, connect, submit, models, shot, send, wait }) => {
  const root = local(info.project)
  const home = local(info.home)
  const files = ['A-synthetic.csv', 'B-synthetic.csv']
  const header = 'Wavenumber (cm-1),Absorbance'
  const markers = new Set()
  const inputs = files.map((name, k) => {
    const rows = [header]
    for (let i = 0; i <= 3600; i++) {
      const x = 4000 - i
      const y = (
        0.09 +
        0.001 * k +
        0.000001 * i +
        Math.exp(-((x - 1740) ** 2) / 500) +
        0.5 * Math.exp(-((x - 2950) ** 2) / 1300)
      ).toFixed(9)
      rows.push(x + ',' + y)
      markers.add(y)
    }
    const file = rows.join('\n')
    writeFileSync(join(root, name), file, { flag: 'wx' })
    return file
  })
  const before = readdirSync(root).sort()
  await project()
  await connect('OpenAI API')
  if (process.env.SPS_CHECK_AUTONOMOUS === '1') {
    await btn('权限模式 · 自动审批').click()
    await page.getByRole('button', { name: /^自主执行 在已委托范围内连续操作/ }).click()
    await btn('权限模式 · 自主执行').waitFor()
    console.log('Verified autonomous mode in this isolated project.')
  }
  await btn('插件').click()
  for (const plugin of ['GhostXPS', 'GhostFTIR']) {
    await btn(plugin).click()
    await btn('安装').click()
    await btn('安装并启用').click({ timeout: 48000 })
    await btn('打开工作台').waitFor({ state: 'visible', timeout: 50000 })
    if (plugin === 'GhostXPS') await btn('返回插件市场').click()
  }
  await btn('工作台').click()
  await btn('打开项目工作台 lab').click()
  await page.getByRole('heading', { name: '可用工具' }).waitFor()
  await btn('GhostFTIR').click()
  await btn('展开 Agent').click()
  await page.locator('iframe[title="GhostFTIR 工作台"]').waitFor()
  const read = (section) => call('ghostftir', 'read', { section })
  await submit('请在当前项目寻峰，分别汇报 A、B 的最小峰距、峰数、分析版本和状态。', [
    discover(),
    call('ghostftir', 'import', { kind: 'absorbance' }, { files }),
    call('ghostftir', 'peaks', { minSpacing: 30 }),
    read('points'),
    read('summary'),
    read('peaks'),
    { text: '计数回执已检查。' },
  ])
  const reply = (n) => JSON.parse(models[n].receipt)
  assert.equal(models.length, 7)
  assert.deepEqual(
    reply(1)
      .data.map((p) => p.id)
      .sort(),
    ['ghostftir', 'ghostxps'],
  )
  for (const n of [2, 3, 5, 6]) assert.ok(reply(n).ok)
  assert.equal(reply(4).code, 'local_only')
  const summary = reply(5).data
  assert.equal(summary.rows.length, 2)
  for (const [i, row] of summary.rows.entries()) {
    assert.deepEqual(row, { id: i ? 'B' : 'A', unit: 'absorbance', points: 3601, peaks: 3 })
  }
  assert.equal(summary.versions.length, 2)
  assert.ok(summary.versions.every((r) => r.minSpacing === 30 && r.revision === 1))
  assert.equal(reply(6).data.rows.length, 6)
  for (const row of reply(6).data.rows) assert.deepEqual(Object.keys(row).sort(), ['id', 'unit'])
  // A read request in a later turn does not inherit a previous field grant.
  await submit('只核对当前分析版本，别汇报峰数。', [
    read('summary'),
    { text: '新一轮核对已结束。' },
  ])
  assert.equal(models.length, 9)
  const restricted = reply(8).data
  assert.equal(restricted.rows.length, 2)
  assert.ok(restricted.rows.every((r) => !Object.hasOwn(r, 'peaks')))
  const refs = reply(8).references.filter((x) => x.sample)
  assert.equal(refs.length, 2)
  const [a, b] = ['A', 'B'].map((sample) => refs.find((x) => x.sample === sample).id)
  for (const n of [8, 9]) {
    const packet = readFileSync(join(home, 'request-' + n + '.json'), 'utf8')
    assert.ok(
      !packet.includes('计数回执已检查') &&
        !packet.includes('分别汇报') &&
        !packet.includes('"peaks":3'),
    )
  }
  const label = '两组比较仅作待核验推断'
  const noteCall = (args) => tool('research', args)
  await submit(label, [
    noteCall({ action: 'write', items: [{ kind: 'inference', text: label, refs: [a, b] }] }),
    { text: '已收到比较假设。' },
  ])
  const comparison = reply(10).records[0].id
  const frame = page.frameLocator('iframe[title="GhostFTIR 工作台"]')
  const selected = (id) => frame.getByLabel('计算样品 ' + id, { exact: true })
  await selected('B').check()
  await selected('A').uncheck()
  await frame.getByLabel('最小峰距', { exact: true }).fill('55')
  send({ observe: true })
  await wait('observing')
  // The pending label is also absent before the worker actually starts.
  // Synchronize on the real run response, then check the GUI and process tree.
  const finished = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/plugins/run' && r.request().method() === 'POST',
    { timeout: 45000 },
  )
  await frame.getByRole('button', { name: /重新寻峰|应用并寻峰/ }).click()
  const run = await finished
  assert.equal(run.status(), 200)
  assert.equal(await run.finished(), null)
  await frame.locator('.targets .pending').waitFor({ state: 'hidden', timeout: 45000 })
  assert.equal(await frame.getByLabel('最小峰距', { exact: true }).inputValue(), '55')
  assert.equal(models.length, 11)
  await page.locator('.draft-status').filter({ hasText: '不支持恢复' }).waitFor()
  assert.equal(
    await page.evaluate(
      async () =>
        (await (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json()).items
          .length,
    ),
    0,
  )
  await shot('01-human-b')
  send({ workers: true })
  const workers = await wait('workers')
  assert.equal(workers.running, 0)
  assert.equal(workers.handles, 0)
  assert.ok(workers.jobs.every((j) => !j.exists && !j.alive))
  assert.equal(workers.jobs.length, 1)
  await submit('重新核对修订号和依赖，不要汇报峰数。', [
    read('summary'),
    noteCall({ action: 'list' }),
    { text: '新版核对完成。' },
  ])
  const fresh = reply(12)
  assert.equal(fresh.data.versions.find((x) => x.id === 'A').revision, 1)
  assert.equal(fresh.data.versions.find((x) => x.id === 'A').minSpacing, 30)
  assert.equal(fresh.data.versions.find((x) => x.id === 'B').revision, 2)
  assert.equal(fresh.data.versions.find((x) => x.id === 'B').minSpacing, 55)
  const b2 = fresh.references.find((x) => x.sample === 'B').id
  assert.equal(fresh.references.find((x) => x.sample === 'A').id, a)
  assert.notEqual(b, b2)
  const checked = (id) => reply(13).items.find((x) => x.id === id)
  assert.ok(checked(a).text && checked(b2).text)
  for (const id of [b, comparison]) {
    assert.equal(checked(id).validity, 'stale')
    assert.equal(checked(id).text, undefined)
  }
  await btn('本对话研究记录').click()
  const dialog = page.getByRole('dialog', { name: '研究记录' })
  await dialog.locator('summary').filter({ hasText: label }).filter({ hasText: '已失效' }).waitFor()
  await shot('02-stale')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  // Hold a real Core turn between request and response. An in-use
  // workbench sends a typed host notice, never its arbitrary display text.
  await submit(
    '同步本次工作台版本。',
    [{ ...read('summary'), hold: true }, { text: '已收到现场变更。' }],
    true,
  )
  await wait('hold')
  const steered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/agent/steer', {
    timeout: 14000,
  })
  await selected('A').check()
  const change = await steered
  assert.equal(change.status(), 204)
  assert.equal(change.request().postDataJSON().notice, true)
  send({ release: true })
  await page.getByText('已收到现场变更。', { exact: true }).waitFor()
  const notice = readFileSync(join(home, 'request-16.json'), 'utf8')
  const changeEvents = (raw) =>
    JSON.parse(raw)
      .input.filter((i) => i.role === 'user')
      .flatMap((i) => i.content ?? [])
      .flatMap((part) => {
        try {
          const item = JSON.parse(part.text)
          return Object.hasOwn(item, 'workbenchEvent') ? [item] : []
        } catch {
          return []
        }
      })
  const notices = changeEvents(notice)
  assert.equal(notices.length, 1)
  assert.deepEqual(Object.keys(notices[0]), ['workbenchEvent'])
  assert.ok(notices[0].workbenchEvent.includes('工作台人工变更'))
  assert.ok(!notice.includes('样品选择已变为'))
  assert.equal(models.length, 16)
  await btn('关闭工程').click()
  await btn('放弃修改').click()
  await page.locator('iframe[title="GhostFTIR 工作台"]').waitFor({ state: 'detached' })
  if (!(await page.getByRole('textbox', { name: '给 Agent 发送消息' }).isVisible()))
    await btn('返回对话').click()
  await submit('关闭工程后哪些依据还可复核？', [
    noteCall({ action: 'list' }),
    { text: '工程已经关闭。' },
  ])
  for (const id of [a, b, b2, comparison]) {
    const row = reply(17).items.find((x) => x.id === id)
    assert.equal(row.validity, 'unavailable')
    assert.equal(row.text, undefined)
  }
  await btn('本对话研究记录').click()
  await dialog
    .locator('summary')
    .filter({ hasText: label })
    .filter({ hasText: '无法复核' })
    .waitFor()
  await shot('03-unavailable')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  assert.equal(models.length, 18)
  for (const n of [17, 18]) {
    const wire = readFileSync(join(home, 'request-' + n + '.json'), 'utf8')
    assert.deepEqual(changeEvents(wire), [])
    assert.ok(!wire.includes('工作台人工变更') && !wire.includes('样品选择已变为'))
  }
  console.log(
    'Typed manual change reached active Core, plugin text suppressed, no reuse after closure',
  )
  console.log(
    'Human B only, A/1/30 unchanged, B/2/55, one released worker, comparison stale then unavailable after discard, 0 idle calls',
  )
  for (const { n } of models) {
    const raw = readFileSync(join(home, 'request-' + n + '.json'), 'utf8')
    assert.ok(!raw.includes(header))
    for (const number of raw.matchAll(/\d+\.\d{9}/g)) {
      assert.ok(!markers.has(number[0]), 'synthetic reading in request ' + n)
    }
  }
  assert.deepEqual(readdirSync(root).sort(), before)
  for (const [i, file] of files.entries())
    assert.equal(readFileSync(join(root, file), 'utf8'), inputs[i])
  console.log(
    '2 plugins, A/B counts 3/3, denied next turn, points blocked, no raw markers, project unchanged',
  )
})

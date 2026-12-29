// Faults are scoped to the disposable app and its own synthetic documents.
import { run, button, local } from './browser-driver.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await run(async ({ page, btn, shot, project, info, restart, ctx, visit, models }) => {
  const home = local(info.project)
  const frame = page.frameLocator('iframe[title="Arrow Lab 工作台"]:visible')
  const objects = frame.locator('g[data-id]')
  const reverse = async () => {
    const previous = await objects.first().getAttribute('data-from')
    await frame.locator('#reverse').click()
    await frame
      .locator('g[data-id]:not([data-from="' + previous + '"])')
      .first()
      .waitFor()
    await page.locator('.task-stop').waitFor({ state: 'hidden' })
  }
  const protectedNow = () =>
    page
      .locator('.draft-status')
      .filter({ hasText: /本机草稿|已恢复/ })
      .waitFor()
  const inventory = () =>
    page.evaluate(
      async () =>
        (await (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json()).items,
    )
  const latest = async () => (await inventory())[0].versions[0]
  const hub = async () => {
    await btn('工作台').click()
    await page.getByRole('heading', { name: '独立开始' }).waitFor()
  }
  const market = async () => {
    await btn('插件').click()
    await btn('Arrow Lab').click()
  }
  const install = async () => {
    await btn('安装').click()
    await btn('安装并启用').click()
    await btn('打开工作台').waitFor()
  }
  const recover = async () => {
    await btn('恢复草稿 lab · Arrow Lab').click()
    await objects.first().waitFor()
    await protectedNow()
    assert.equal(await objects.count(), 1)
    await page.getByLabel('未保存', { exact: true }).waitFor()
  }
  const save = async (name) => {
    await frame.locator('#save').click()
    const d = page.getByRole('dialog', { name: '保存工程' })
    await d.getByLabel('文件名或相对路径').fill(name)
    await button(d, '确认写入').click()
    await page.waitForFunction(() => !document.querySelector('[aria-label="未保存"]'))
    await page.waitForFunction(
      async () =>
        !(await (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json()).items
          .length,
    )
  }
  await project()
  await market()
  await install()
  await hub()
  await btn('打开项目工作台 lab').click()
  await btn('Arrow Lab').click()
  const box = await frame.locator('svg').boundingBox()
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2
  await page.mouse.move(x - 110, y - 90)
  await page.mouse.down()
  await page.mouse.move(x + 70, y, { steps: 19 })
  await page.mouse.up()
  await objects.first().waitFor()
  await protectedNow()
  const original = await latest()
  const start = await objects.first().getAttribute('data-from')
  await btn('关闭工作台').click()
  await btn('取消').click()
  assert.equal((await latest()).revision, original.revision)
  // A separate tab cannot delete a live editor's recovery point.
  const other = await ctx.newPage()
  await visit(other)
  await button(other, '工作台').click()
  await button(other, '放弃草稿 lab · Arrow Lab').click()
  await button(other, '确认放弃草稿').click()
  await other.getByText(/草稿仍保留。其他窗口/).waitFor()
  assert.equal((await latest()).revision, original.revision)
  await other.close()
  // A storage failure gets bounded retries and an honest warning.
  let failures = 0
  const fail = async (route) => {
    failures++
    await route.fulfill({ status: 507, json: { error: '测试空间不足' } })
  }
  await page.route('**/api/drafts/put', fail)
  await reverse()
  await page
    .locator('.draft-status')
    .filter({ hasText: /草稿未更新.*上次/ })
    .waitFor()
  assert.equal(failures, 3)
  assert.equal((await latest()).revision, original.revision)
  await shot('01-write-failed')
  await page.unroute('**/api/drafts/put', fail)
  // A delayed acknowledgement must not mark subsequent edits as protected.
  let notify, proceed
  const started = new Promise((resolve) => {
    notify = resolve
  })
  const gate = new Promise((resolve) => {
    proceed = resolve
  })
  await page.route(
    '**/api/drafts/put',
    async (route) => {
      const response = await route.fetch()
      notify()
      await gate
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await reverse()
  await started
  await reverse()
  await page
    .locator('.draft-status')
    .filter({ hasText: /待写入/ })
    .waitFor()
  proceed()
  await protectedNow()
  const current = await latest()
  assert.equal(current.meta.version, original.meta.version + 3)
  assert.equal(current.sequence, original.sequence + 2)
  assert.notEqual(await objects.first().getAttribute('data-from'), start)
  const edited = await objects.first().getAttribute('data-from')
  page.on('dialog', async (d) => {
    assert.equal(d.type(), 'beforeunload')
    await d.accept()
  })
  await restart()
  await market()
  await btn('停用').click()
  await btn('启用').waitFor()
  await hub()
  await page.locator('.draft-line').filter({ hasText: '需要启用插件' }).waitFor()
  assert.equal((await latest()).revision, current.revision)
  await market()
  await btn('卸载').click()
  await btn('确认卸载').click()
  await btn('安装').waitFor()
  await hub()
  await page.locator('.draft-line').filter({ hasText: '需要重新安装插件' }).waitFor()
  await shot('02-uninstalled')
  assert.equal((await latest()).revision, current.revision)
  await market()
  await install()
  await hub()
  await recover()
  assert.equal(await objects.first().getAttribute('data-from'), edited)
  // Keep changing the view's actual document faster than the quiet period.
  // Even then a recovery point must appear before editing ends.
  const revision = (await latest()).sequence
  const then = Date.now()
  const revisions = []
  while (Date.now() - then < 4550) {
    await reverse()
    revisions.push((await latest()).sequence)
    await new Promise((resolve) => setTimeout(resolve, 115))
  }
  assert(revisions.length >= 7)
  assert(revisions.some((n) => n > revision))
  await protectedNow()
  const newest = await latest()
  assert.equal(newest.meta.version, current.meta.version + revisions.length)
  console.log(
    'continuous edits',
    revisions.length,
    'intermediate committed drafts',
    Math.max(...revisions) - revision,
  )
  // The write is real, but its acknowledgement is delayed until after a
  // new user edit. Only the older version may reach the chosen file.
  let written, releaseSave
  const sent = new Promise((resolve) => {
    written = resolve
  })
  const reply = new Promise((resolve) => {
    releaseSave = resolve
  })
  await page.route(
    '**/api/plugins/save',
    async (route) => {
      const response = await route.fetch()
      written()
      await reply
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const beforeSave = await objects.first().getAttribute('data-from')
  await frame.locator('#save').click()
  const d = page.getByRole('dialog', { name: '保存工程' })
  await d.getByLabel('文件名或相对路径').fill('older.arrows.json')
  await button(d, '确认写入').click()
  await Promise.race([
    sent,
    new Promise((_, reject) => setTimeout(() => reject(Error('missing test save')), 9500).unref()),
  ])
  await frame.locator('#reverse').click()
  await frame
    .locator('g[data-id]:not([data-from="' + beforeSave + '"])')
    .first()
    .waitFor()
  releaseSave()
  await page.locator('.task-stop').waitFor({ state: 'hidden' })
  await protectedNow()
  const afterSave = await latest()
  assert.equal(afterSave.meta.version, newest.meta.version + 1)
  assert.equal(
    JSON.parse(readFileSync(join(home, 'older.arrows.json'))).arrows[0].from.join(','),
    beforeSave,
  )
  await page.getByLabel('未保存', { exact: true }).waitFor()
  await shot('03-newer-edit')
  const path = join(home, 'first.arrows.json')
  await save('first.arrows.json')
  assert.equal(JSON.parse(readFileSync(path)).arrows.length, 1)
  await reverse()
  await protectedNow()
  assert.equal((await latest()).meta.origin, true)
  writeFileSync(path, 'external revision')
  await page.reload()
  await page.getByRole('heading', { name: '独立开始' }).waitFor()
  assert.equal(await page.locator('iframe').count(), 0)
  await btn('关闭提示').click()
  await page.getByText(/恢复为副本，保留原文件/).waitFor()
  await recover()
  await btn('关闭提示').click()
  assert.equal(readFileSync(path, 'utf8'), 'external revision')
  await shot('03-origin-protected')
  await save('restored-copy.arrows.json')
  assert.equal(readFileSync(path, 'utf8'), 'external revision')
  assert.equal(JSON.parse(readFileSync(join(home, 'restored-copy.arrows.json'))).arrows.length, 1)
  assert.equal(models.length, 0)
  console.log(
    'cancel, cross-tab discard, 507 bounded retries, stale response, disabled, uninstall/reinstall, external modification, copy-only save',
  )
})

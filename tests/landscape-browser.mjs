// Actual installed GhostPen, actual Core, deterministic loopback Responses.
// All geometry below is generated. No project files or live messages are used.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { run, button, local, call, tool } from './browser-driver.mjs'

const pt = (x, y) => [x, y].map((n) => +n.toFixed(3))
function stroke(id, points) {
  const as = 'line' + id
  return [
    {
      op: 'arrow.create',
      as,
      kind: 'curved',
      from: points[0],
      to: points.at(-1),
      samples: points.slice(1, -1),
    },
    { op: 'arrow.style', arrow: as, start: 'none', end: 'none' },
  ]
}
function landscape() {
  const lines = []
  const draw = (a, b, c, ...d) => lines.push(stroke(lines.length, [a, b, c, ...d]))
  let seed = 191
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  // Layered mountain silhouettes, foliage and bank reflections.
  for (const [x, h, w, y] of [
    [-10, 5, 5, 1],
    [-5, 8, 5, 1],
    [0, 4, 5, 1],
    [9, 6, 6, 1],
    [13, 3, 3, 1],
    [-14, 3, 4, 0],
    [-8, 4, 5, 0],
    [6, 3, 5, 0],
  ]) {
    const top = (t) =>
      y + h * (1 - Math.abs(t) ** 1.3) + Math.sin(t * 11) * 0.32 + Math.sin(t * 27) * 0.11
    for (let i = -6; i < 6; i++) {
      const points = Array.from({ length: 7 }, (_, j) => {
        const t = (i + j / 6) / 6
        return pt(x + w * t, top(t))
      })
      draw(...points)
    }
    for (let i = 0; i < 20; i++) {
      const t = random() * 1.6 - 0.8,
        u = x + w * t,
        v = top(t) - random() * 0.36
      const length = Math.min(v - y, 0.4 + random() * h * 0.75)
      draw(
        pt(u, v),
        pt(u + 0.24, v - length * 0.25),
        pt(u - 0.12, v - length * 0.5),
        pt(u + 0.5, v - Math.max(0.37, length)),
      )
    }
  }
  for (let i = 0; i < 7; i++) {
    const x = -14 + i * 0.88,
      y = -2 + random() * 0.5,
      h = 1 + random() * 2
    draw(pt(x, y), pt(x + 0.11, y + h * 0.6), pt(x, y + h))
    for (let j = 0; j < 6; j++) {
      const k = y + h * (1 - j * 0.12),
        w = 0.22 + j * 0.09
      draw(pt(x - w, k - 0.38), pt(x, k), pt(x + w, k - 0.38))
    }
  }
  for (let i = 0; i < 6; i++) {
    const ring = (a) => pt(4 + 1.18 * Math.cos(a), 6 + 1.18 * Math.sin(a))
    draw(...Array.from({ length: 6 }, (_, j) => ring(((i + j / 5) * Math.PI) / 3)))
  }
  while (lines.length < 395) {
    const x = random() * 28 - 15,
      y = -0.25 - 6 * random(),
      w = 0.5 + 2.5 * random()
    draw(pt(x, y), pt(x + w * 0.4, y + 0.08), pt(x + w, y))
  }
  return lines
}
const paint = landscape()
assert.equal(paint.length, 395)
const inspect = () => call('ghostpen', 'inspect', { kind: 'arrow', limit: 1 })
const apply = (base, ops) => call('ghostpen', 'apply', { base, ops })
await run(async ({ page, btn, project, connect, submit, models, shot, info, restart }) => {
  const home = local(info.home)
  const request = () =>
    JSON.parse(readFileSync(join(home, 'request-' + models.at(-1).n + '.json'), 'utf8'))
  const frame = page.frameLocator('iframe[title="GhostPen 工作台"]:visible')
  const paths = frame.locator('svg.canvas g[data-arrow]')
  const inventory = () =>
    page.evaluate(
      async () =>
        (await (await fetch('/api/drafts', { headers: { 'X-SPS': 'workbench' } })).json()).items,
    )
  const ready = async () =>
    page
      .locator('.draft-status')
      .filter({ hasText: /本机草稿|已恢复/ })
      .waitFor()
  const agent = async () => {
    await page
      .getByRole('button', { name: /^(展开|收起) Agent$/ })
      .first()
      .waitFor()
    if (await btn('展开 Agent').count()) await btn('展开 Agent').click()
    await page.getByRole('textbox', { name: '给 Agent 发送消息' }).waitFor()
  }
  await project()
  await connect('OpenAI API')
  await btn('插件').click()
  await btn('GhostPen').click()
  await btn('安装').click()
  await btn('安装并启用').click()
  await btn('打开工作台').waitFor()
  await btn('工作台').click()
  await btn('打开项目工作台 lab').click()
  await btn('GhostPen').click()
  await agent()
  if (await btn('权限模式 · 自动审批').count()) {
    await btn('权限模式 · 自动审批').click()
    await page.getByRole('button', { name: /^自主执行 在已委托范围内/ }).click()
  }
  await submit('绘制一张合成线稿，只在工作台里做，不导出。', [
    { text: '先画轮廓，再沿岸线展开。PLAN_RIVER_191' },
  ])
  await submit('继续', [
    tool('research', { action: 'list' }),
    { text: '没有查到已有记录。准备画底稿。' },
  ])
  assert.match(JSON.stringify(request().input), /PLAN_RIVER_191/)
  const basis = (i) => stroke(i, [pt(-16 + i, -i * 0.17), pt(0, 0.1), pt(16 - i, -i * 0.17)])
  await submit('用五条可编辑曲线做好底稿。', [
    call('ghostpen', 'new', { ops: basis(0) }),
    ...[1, 2, 3, 4].map((i) => apply(i, basis(i))),
    { text: '底稿完成。BASE_191' },
  ])
  const receipt = () => JSON.parse(models.at(-1).receipt)
  console.log('underlay', receipt().code, receipt().version, await paths.count())
  assert.equal(receipt().version, 5)
  assert.equal(await paths.count(), 5)
  await submit('决定留下水面，不要写盘。', [{ text: '保留水面，在左岸加松林。PINE_191' }])
  const steps = [
    inspect(),
    apply(5, [{ op: 'arrow.create', kind: 'curved', from: [1, 0], to: [1, 0] }]),
    inspect(),
  ]
  for (let i = 0; i < 10; i++) {
    steps.push(
      inspect(),
      apply(5 + i, paint.slice(40 * i, 40 * (i + 1)).flat()),
      inspect(),
      inspect(),
    )
  }
  steps.splice(7, 0, call('ghostpen', 'check', { visual: 'invalid' }))
  steps.splice(13, 0, call('ghostpen', 'preview', { labels: 'invalid', widthMm: -1 }))
  steps.splice(24, 0, call('ghostpen', 'check', { visual: true, dpi: -1, widthMm: -1 }))
  assert.equal(steps.length, 46)
  const start = models.length
  await submit('新任务，把当前合成底稿改成山水画，继续用曲线。', [
    ...steps,
    { text: '山水画已完成，新增三百九十五条曲线。INK_DONE_191' },
  ])
  const receipts = models.slice(start + 1).map((m) => JSON.parse(m.receipt))
  const failures = receipts
    .map((r, i) => (r.ok ? null : [i, steps[i].args.operation, r.code]))
    .filter(Boolean)
  const versions = receipts
    .filter((r, i) => r.ok && steps[i].args.operation === 'apply')
    .map((r) => r.version)
  console.log(
    'receipts',
    receipts.length,
    'failures',
    JSON.stringify(failures),
    'versions',
    versions.join(','),
    'curves',
    await paths.count(),
  )
  assert.equal(receipts.length, 46)
  assert.deepEqual(versions, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  assert.equal(failures.length, 4)
  assert.equal(await paths.count(), 400)
  await button(frame, '适应').click()
  await ready()
  await shot('01-mountains')
  assert.equal((await inventory()).length, 1)
  assert(!readdirSync(local(info.project)).some((s) => s.endsWith('.ghostpen')))
  const hash = new URL(page.url()).hash
  page.on('dialog', async (d) => {
    assert.equal(d.type(), 'beforeunload')
    await d.accept()
  })
  await page.reload()
  await paths.first().waitFor()
  assert.equal(await paths.count(), 400)
  await ready()
  await agent()
  await button(frame, '适应').click()
  await shot('02-returned')
  const checkCold = () => {
    const text = JSON.stringify(request().input)
    for (const word of [
      'PLAN_RIVER_191',
      '没有查到已有记录',
      'BASE_191',
      'PINE_191',
      'INK_DONE_191',
    ])
      assert.equal(text.split(word).length - 1, 1, word)
    assert.doesNotMatch(
      text,
      /function_call|arrow\.create|documentKey|\.blob|recovery-v1|line390|sps-local-fixture/,
    )
  }
  await submit('回来看一眼刚才的构图，只说下一步。', [{ text: '本轮只讨论，不重新画。' }])
  checkCold()
  const current = request()
    .input.filter((x) => x.role === 'user')
    .at(-1)
  const data = JSON.parse(current.content.at(-1).text)
  assert.match(JSON.stringify(data.workbench), /已打开，恢复副本，未保存/)
  assert.equal(data.context.task.completed, 42)
  assert.equal(data.context.task.failed, 4)
  assert.equal(data.context.task.lastSuccess.version, 15)
  assert.equal(data.context.task.lastSuccess.validity, 'unavailable')
  assert.equal(await paths.count(), 400)
  await btn('关闭工作台').click()
  await btn('不保存并关闭').click()
  await page.getByRole('heading', { name: '独立开始' }).waitFor()
  assert.equal((await inventory()).length, 0)
  await restart(hash)
  await submit('之前画过什么，现在能继续编辑原稿吗？只核对，不要重画。', [
    { text: '之前完成过山水画，当前没有原工程。' },
  ])
  checkCold()
  const last = JSON.parse(
    request()
      .input.filter((x) => x.role === 'user')
      .at(-1)
      .content.at(-1).text,
  )
  assert.equal(last.context.task.lastSuccess.validity, 'unavailable')
  assert.doesNotMatch(JSON.stringify(last), /已打开/)
  assert.equal(await page.locator('iframe').count(), 0)
  assert.equal((await inventory()).length, 0)
  await shot('03-history-only')
  console.log('5/5 cold, 395 added plus 5 editable, explicit discard, no replay')
})

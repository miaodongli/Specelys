// Windows Chrome, a disposable home and scripted Responses fixture.
// An unmodified, separately supplied offline package exercises the real host.
import { run, tool, call, discover, local } from './browser-driver.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const source = process.env.SPS_LOCAL_PKG
assert.ok(source, 'Set SPS_LOCAL_PKG to an isolated directory containing the test archive')
await run(
  async ({ page, btn, project, info, connect, submit, shot, models, network, wait, send }) => {
    await project()
    await connect('OpenAI API')
    const before = readdirSync(local(info.project)).sort()
    const done = async (text) => {
      await page.locator('.msg.agent').filter({ hasText: text }).last().waitFor({ timeout: 35000 })
      await btn('发送').waitFor()
    }
    const selectMode = async (name) => {
      await page.getByRole('button', { name: /^权限模式 ·/ }).click()
      await page.getByRole('button', { name: new RegExp('^' + name) }).click()
      await btn('权限模式 · ' + name).waitFor()
    }
    const prompt = page.getByRole('group', { name: '待审批' })
    const search = tool('plugin_search', { source: '@source' })
    const install = tool('plugin_install', { candidate: '@candidate' })
    const inspect = tool('plugin_inspect', { candidate: '@candidate' })
    const answer = (n) => JSON.parse(models[n].receipt)
    const question = '从 ' + source + ' 找到本机插件，安装并画两支箭头，不保存。'
    await submit(question, [search, { text: '已拒绝访问。' }], true)
    await prompt.getByText('检查外部插件来源').waitFor()
    await shot('request')
    await btn('拒绝').click()
    await done('已拒绝访问。')
    assert.equal(answer(1).code, 'permission_denied')
    assert(!JSON.stringify(models).includes(source))
    assert(!network.some(([, path]) => path === '/api/plugins/import'))
    await submit(
      question,
      [
        search,
        inspect,
        install,
        discover('ghostpen'),
        discover('ghostpen', 'arrow'),
        call('ghostpen', 'new', {
          ops: [
            { op: 'arrow.create', kind: 'reaction', from: [-5, 0], to: [-1, 0] },
            { op: 'arrow.create', kind: 'reaction', from: [1, 0], to: [5, 0] },
          ],
        }),
        { text: '两支箭头已绘制。' },
      ],
      true,
    )
    await prompt.getByText('检查外部插件来源').waitFor()
    await btn('允许一次').click()
    await prompt.getByText('安装并启用插件').waitFor()
    await shot('install')
    await btn('安装并启用').click()
    await done('两支箭头已绘制。')
    await wait('review')
    assert.equal(answer(5).action, 'install')
    assert.equal(answer(6).data.length, 26)
    assert.ok(answer(7).data.input.operations['arrow.reverse'])
    assert.equal(answer(8).ok, true)
    assert(!network.some(([, path]) => path === '/api/plugins/import'))
    const frame = page.frameLocator('iframe[title="GhostPen 工作台"]')
    const arrows = frame.locator('svg.canvas g[data-arrow]:not([data-arrow-preview])')
    await arrows.nth(1).waitFor()
    const points = () =>
      arrows.evaluateAll((groups) =>
        groups.map((g) =>
          Array.from(g.querySelectorAll('polygon'), (p) => p.getAttribute('points')),
        ),
      )
    const original = await points()
    assert.equal(original.length, 2)
    const pos = await arrows.nth(1).boundingBox()
    await frame.getByRole('button', { name: '选择', exact: true }).click()
    await page.mouse.click(pos.x + pos.width / 2, pos.y + pos.height / 2)
    await frame.getByRole('button', { name: '反转方向', exact: true }).waitFor()
    await shot('selected')
    await selectMode('受限制')
    const edit = [
      call('ghostpen', 'inspect', { kind: 'selected' }),
      call('ghostpen', 'arrow', { op: 'arrow.reverse', arrow: 'selected', base: '@version' }),
    ]
    await submit('反转我选中的箭头，不保存。', [...edit, { text: '右箭头已调转。' }], true)
    await prompt.getByText('修改工作台工程').waitFor()
    assert.deepEqual(await points(), original)
    await shot('restricted')
    await btn('允许一次').click()
    await done('右箭头已调转。')
    const after = await points()
    assert.equal(after.length, 2)
    assert.deepEqual(after[0], original[0])
    assert.notDeepEqual(after[1], original[1])
    // The guest auto-fits the view to leave space for its inspector. Compare
    // the tail midpoint and tip in drawing coordinates, independent of zoom.
    const ends = ([shaft, head]) => {
      const a = shaft.split(' ').map((pair) => pair.split(',').map(Number))
      return [[a[0][0], (a[0][1] + a.at(-1)[1]) / 2], head.split(' ')[0].split(',').map(Number)]
    }
    assert.deepEqual(ends(after[1]), ends(original[1]).reverse())
    console.log('Drawing endpoints', JSON.stringify([original.map(ends), after.map(ends)]))
    await shot('reversed')
    await selectMode('自主执行')
    await submit('恢复选中箭头的方向。', [...edit, { text: '已恢复。' }])
    assert.deepEqual(await points(), original)
    await selectMode('自动审批')
    send({ review: 'ask' })
    await wait('reviewSet')
    await submit('再次反转选中的箭头。', edit, true)
    await prompt.getByText('修改工作台工程').waitFor()
    await btn('停止').click()
    await btn('发送').waitFor()
    assert.deepEqual(await points(), original)
    assert.deepEqual(readdirSync(local(info.project)).sort(), before)
    for (const { n } of models) {
      const raw = readFileSync(join(local(info.home), 'request-' + n + '.json'), 'utf8')
      assert(
        !raw.includes(source) &&
          !raw.includes('BEGIN PRIVATE KEY') &&
          !raw.includes('index.html') &&
          !raw.includes('data:image/'),
      )
    }
    console.log(
      'Real package, synthetic model: install, same-turn discovery, two arrows, selection, single reversal, undo by second reversal, approval cancellation.',
    )
  },
)

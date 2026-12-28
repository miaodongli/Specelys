// Check the installed shell with synthetic text, a disposable project and the
// local model fixture. No real account, file or preference is reused.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { button, local, run } from './browser-driver.mjs'

await run(async ({ page, project, info, btn, connect, submit, shot, models, dir }) => {
  const root = local(info.project)
  const input = page.getByRole('textbox', { name: '给 Agent 发送消息' })
  const size = page.locator('#answer-size')
  const theme = page.locator('#sps-theme')
  const metrics = []
  const view = (width, height = 820) => page.setViewportSize({ width, height })
  const settings = async (style, n) => {
    await btn('设置').click()
    await btn('通用设置').click()
    await theme.selectOption(style)
    await size.selectOption(String(n))
  }
  const fits = async (locator, name) => {
    await locator.waitFor()
    const box = await locator.evaluate((e) => {
      const { left, top, right, bottom } = e.getBoundingClientRect()
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
      return {
        name: e.className,
        left,
        top,
        right,
        bottom,
        width: innerWidth,
        height: innerHeight,
        overflow: e.scrollWidth - e.clientWidth,
        visible: e.contains(hit),
      }
    })
    assert(
      box.left >= -0.5 &&
        box.right <= box.width + 0.5 &&
        box.top >= -0.5 &&
        box.bottom <= box.height + 0.5 &&
        box.overflow <= 1 &&
        box.visible,
      name + ': ' + JSON.stringify(box),
    )
  }
  const measure = async () => {
    const m = await page.evaluate(() => {
      const get = (q) => document.querySelector(q)
      const css = (q) => getComputedStyle(get(q))
      const r = (q) => get(q).getBoundingClientRect()
      return {
        theme: document.documentElement.dataset.theme,
        width: innerWidth,
        edge: r('.stream').right,
        body: css('.answer').fontSize,
        input: css('.composer textarea').fontSize,
        send: css('.composer .send').backgroundColor,
        paper: css('html').backgroundColor,
        sidebar: css('.rail').backgroundColor,
        links: css('.project-file-link').color,
        controls: Math.abs(r('.composer .send').top - r('.composer .quick-menu').top),
        overflow: Math.max(
          ...['.shell', '.home', '.rail', '.column', '.composer', '.stream'].map(
            (q) => get(q).scrollWidth - get(q).clientWidth,
          ),
        ),
      }
    })
    assert(m.overflow <= 1 && Math.abs(m.edge - m.width) < 1 && m.controls < 6, JSON.stringify(m))
    assert.equal(m.body, m.input)
    assert.notEqual(m.paper, m.send)
    assert.notEqual(m.paper, m.sidebar)
    assert.notEqual(m.paper, m.links)
    metrics.push(m)
  }
  await view(1320, 820)
  await btn('项目与工具').click()
  const tools = page.getByRole('dialog', { name: '项目与工具' })
  await button(tools, '选择项目文件夹').waitFor()
  await page.keyboard.press('Escape')
  assert(await btn('项目与工具').evaluate((e) => e === document.activeElement))
  await project()
  await connect('OpenAI API')
  await input.focus()
  await shot('welcome')
  const cat = page.locator('.lab-cat')
  const animation = () =>
    cat.locator('.cat-tail').evaluate((e) => getComputedStyle(e).animationName)
  assert.equal(await cat.getAttribute('data-state'), 'idle')
  assert.equal(await cat.evaluate((e) => getComputedStyle(e).pointerEvents), 'none')
  const paper = page.locator('.lab-paper')
  for (const label of ['R–COOH', 'SOCl₂', 'R–COCl', 'H₂, Pd/BaSO₄', 'R–CHO'])
    assert((await paper.textContent()).includes(label))
  assert.equal(await paper.evaluate((e) => getComputedStyle(e).pointerEvents), 'none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await animation(), 'none')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.notEqual(await animation(), 'none')
  await btn('设置').click()
  await btn('通用设置').click()
  const style = page.getByLabel('实验室橘猫')
  await style.selectOption('still')
  assert.equal(await animation(), 'none')
  await style.selectOption('off')
  assert.equal(await cat.count(), 0)
  await style.selectOption('on')
  await btn('关闭').click()
  assert.equal(await cat.count(), 1)
  await input.fill('第一行中文输入\n下一段继续输入，测试猫爪不会遮挡长文本。'.repeat(3))
  await shot('multiline')
  await input.fill('')
  const path = '实验记录.md',
    list = '待确认清单.csv'
  writeFileSync(join(root, path), '# 实验记录\n\n以下为界面验收的合成内容。')
  writeFileSync(join(root, list), '样品,项目\nB,时间\nC,备注')
  const reply =
    '三份记录已经合并到 [实验记录.md](实验记录.md)，原件保留在各自的文件夹里。\n\n**还有两处需要你确认**\n\n- 样品 B 的制备时间只写了日期，暂时留空了具体时间。\n- 样品 C 有两份备注，我保留了两版，并标出了差异。\n\n你可以打开 [待确认清单.csv](待确认清单.csv) 逐项核对。'
  const prompt = '帮我整理今天的实验记录，把还需要确认的地方标出来。'
  await submit(prompt, [{ text: reply }], true)
  await page.locator('.answer').getByText('还有两处需要你确认').waitFor()
  await btn('发送').waitFor()
  await page.mouse.move(1, 1)
  await measure()
  await shot('conversation')
  assert.equal(await paper.count(), 0)
  await page.locator('.lab-cat[data-state=idle]').waitFor()
  assert.equal(await page.getByRole('button', { name: '数据与权限' }).count(), 0)
  for (const menu of [false, true]) {
    if (menu) await btn('更多操作').click()
    const container = menu ? page.getByRole('dialog', { name: '更多操作' }) : page.locator('.rail')
    await button(container, '帮助').click()
    const help = page.getByRole('dialog', { name: '帮助' })
    await help.waitFor()
    assert.equal(await help.locator('details[open]').count(), 0)
    const permissions = help.locator('details').filter({ hasText: '数据与权限' })
    await permissions.locator('summary').click()
    const body = await permissions.innerText()
    assert.match(body, /云端模型/)
    assert.match(body, /科研原件/)
    assert.doesNotMatch(body, /模型设置|模型配置|ChatGPT|DeepSeek|OpenAI|Kimi|Qwen|GLM/i)
    assert.equal(await help.getByRole('button').count(), 1)
    await help.getByText('研究记忆与引用', { exact: true }).click()
    assert.equal(await help.locator('details[open]').count(), 1)
    assert.equal(await permissions.locator('p').first().isVisible(), false)
    if (!menu) await shot('help')
    await help.getByRole('button', { name: '关闭' }).click()
  }
  await btn('项目与工具').click()
  await button(tools, '浏览项目文件').click()
  await page.getByRole('complementary', { name: '项目文件' }).waitFor()
  await btn('关闭项目文件').click()
  await settings('dark', 22)
  await shot('settings-dark')
  await btn('关闭').click()
  await measure()
  await shot('conversation-dark')
  await page.locator('.answer').getByRole('link', { name: path }).click()
  await page.locator('.file-markdown').waitFor()
  await shot('file-dark')
  await btn('关闭项目文件').click()
  for (const width of [1180, 920, 768, 520, 390, 320]) {
    await view(width, 810)
    await measure()
    for (const name of ['项目与工具', '更多操作']) {
      await btn(name).click()
      await fits(page.getByRole('dialog', { name }), name)
      await page.keyboard.press('Escape')
    }
    if (width === 320 || width === 390) {
      await shot('small-' + width)
      await settings('dark', 22)
      await fits(page.locator('.appearance-box'), 'settings')
      await btn('关闭').click()
    }
  }
  await view(1320)
  await page.reload()
  await page.locator('.answer').getByText('还有两处需要你确认').waitFor()
  await measure()
  assert.equal(metrics.at(-1).body, '22px')
  assert.equal(metrics.at(-1).theme, 'dark')
  await settings('light', 12)
  await btn('关闭').click()
  await measure()
  assert.equal(metrics.at(-1).body, '12px')
  await settings('light', 16)
  await btn('关闭').click()
  await page.getByRole('button', { name: '更多操作' }).click()
  await button(page.getByRole('dialog', { name: '更多操作' }), '帮助').click()
  await page.getByRole('dialog').waitFor()
  assert.equal(models.length, 1)
  writeFileSync(join(dir, 'layout.json'), JSON.stringify(metrics, null, 2))
  console.log(
    'Shell checks',
    metrics.length,
    'sizes',
    metrics.map((m) => [m.width, m.body, m.theme]),
  )
})

// Windows Chrome and a disposable Ubuntu HOME. Only the short model replies are scripted.
import { run, local, tool } from './browser-driver.mjs'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
const hash = (data) => createHash('sha256').update(data).digest('hex')
await run(
  async ({
    page,
    ctx,
    info,
    btn,
    shot,
    project,
    connect,
    send,
    wait,
    models,
    dir,
    network,
    restart,
  }) => {
    const root = local(info.project)
    const html =
      '<!doctype html><html lang="zh"><meta charset="utf-8"><title>本机示例</title><style>body{font:20px system-ui;padding:6%;color:#0b443a}button{padding:12px 28px;background:#0a6854;color:white;font:inherit;border:0;border-radius:9px}</style><h1>换算练习</h1><p>3 千米等于多少米？</p><button id="pick">3000 米</button><p id="score"></p><script>try{parent.document.title="UNSAFE"}catch(e){document.body.dataset.frame="isolated"}document.querySelector("#pick").onclick=()=>{document.querySelector("#score").textContent="答对了"}</script></html>'
    const py = 'from pathlib import Path\nprint("hello 项目")\n'
    writeFileSync(join(root, '演示 项目.html'), html)
    writeFileSync(join(root, 'demo.py'), py)
    writeFileSync(join(root, 'results', 'notes.md'), '# 说明\n\n[打开脚本](run.py)')
    writeFileSync(join(root, 'results', 'run.py'), py)
    writeFileSync(join(root, '空文件.txt'), '')
    writeFileSync(
      join(root, '本机图片.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    writeFileSync(join(root, '测试数据.bin'), Buffer.alloc(526380, 0xa7))
    mkdirSync(join(root, '嵌套文件夹'))
    const outside = []
    await ctx.route('**/*', (r) => {
      const uri = new URL(r.request().url())
      if (uri.hostname === '127.0.0.1' || uri.protocol === 'blob:') return r.continue()
      outside.push(uri.origin)
      return r.abort()
    })
    const title = page.locator('.chat-title b')
    const composer = page.getByRole('textbox', { name: '给 Agent 发送消息' })
    const metrics = {}
    const stream = page.locator('.home .stream')
    const side = page.getByRole('complementary', { name: '项目文件' })
    const link = (label) =>
      page.locator('.msg.agent').getByRole('link', { name: label, exact: true })
    async function queue(text, steps = []) {
      send({ queue: [...steps, { text }] })
      await wait('queued')
    }
    async function submit(question, answer, steps = [], done) {
      await queue(answer, steps)
      await composer.fill(question)
      await btn('发送').click()
      await page
        .locator('.msg.agent')
        .filter({ hasText: done || answer })
        .last()
        .waitFor({ timeout: 48000 })
      await btn('发送').waitFor()
    }
    async function measure(label) {
      const data = await page.evaluate(() => {
        const box = (sel) => document.querySelector(sel)?.getBoundingClientRect()
        const fs = (sel) =>
          Number.parseFloat(getComputedStyle(document.querySelector(sel)).fontSize)
        const s = document.querySelector('.home .stream')
        const p = document.querySelector('.picker-popup')
        return {
          w: innerWidth,
          h: innerHeight,
          left: box('.home').left,
          edge: box('.home .stream').right,
          body: box('.stream-content').width,
          entry: box('.entry').width,
          scroll: s.scrollTop,
          max: s.scrollHeight - s.clientHeight,
          sizes: [
            '.msg.agent .answer',
            '.msg.you',
            '.composer textarea',
            '.model-picker',
            '.command summary code',
            '.homeTop',
          ].map(fs),
          across: Math.max(
            document.documentElement.scrollWidth - innerWidth,
            ...['.shell', '.home', '.composer', '.column', '.stream'].map((q) => {
              const e = document.querySelector(q)
              return e.scrollWidth - e.clientWidth
            }),
          ),
          picker: p && [
            p.getBoundingClientRect().x,
            p.getBoundingClientRect().bottom,
            p.scrollWidth - p.clientWidth,
          ],
          send: box('.send').right,
        }
      })
      metrics[label] = data
      console.log(label, JSON.stringify(data))
      assert(Math.abs(data.edge - data.w) <= 1)
      assert(Math.abs(data.body - data.entry) < 2)
      assert(data.across < 2)
      assert(data.send <= data.w)
      if (data.picker)
        assert(data.picker[0] >= 0 && data.picker[1] <= data.h + 1 && data.picker[2] < 2)
      return data
    }
    const sizes = async (n) => {
      await btn('设置').click()
      await btn('通用设置').click()
      await page.locator('#answer-size').selectOption(String(n))
      await btn('关闭').click()
    }
    async function download(button, expected, name) {
      const [d] = await Promise.all([
        page.waitForEvent('download', { timeout: 8000 }),
        button.click(),
      ])
      assert.equal(d.suggestedFilename(), name)
      const got = hash(readFileSync(await d.path()))
      assert.equal(got, hash(expected))
      console.log('download', name, got.slice(0, 12))
    }
    await page.setViewportSize({ width: 1852, height: 889 })
    await page.getByRole('heading', { name: '我们要做什么？' }).waitFor()
    await shot('01-fresh')
    await project()
    await page.getByRole('heading', { name: '我们要在 lab 中做什么？' }).waitFor()
    await btn('项目菜单 lab').click()
    await page.getByRole('dialog', { name: '选择或管理项目' }).waitFor()
    assert.equal(await page.getByRole('dialog', { name: '数据与权限' }).count(), 0)
    await shot('02-project')
    await page.keyboard.press('Escape')
    for (const action of ['插件市场', '添加工具 从插件市场安装', '插件']) {
      if (action !== '插件') await btn('工作台').click()
      await btn(action).click()
      await btn('GhostFTIR').waitFor({ timeout: 5000 })
      assert.equal(await page.getByText('本机软件源中没有此插件。').count(), 0)
      await btn('GhostFTIR').click()
      await btn('安装').waitFor()
      await btn('返回插件市场').click()
      await btn('返回').click()
      if (await btn('回到对话').isVisible()) await btn('回到对话').click()
      console.log('market', action, 'OK')
    }
    await btn('工作台').click()
    await btn('添加工具 从插件市场安装').click()
    await btn('GhostFTIR').waitFor()
    await shot('03-market')
    await btn('返回').click()
    await btn('回到对话').click()
    await connect()
    await sizes(18)
    await shot('04-welcome')
    await btn('选择模型').click()
    assert.equal(await page.locator('.effort-picker').count(), 0)
    assert.deepEqual(await page.locator('.effort-steps button').allTextContents(), [
      'none',
      'low',
      'high',
      'max',
    ])
    await page.getByRole('slider').press('End')
    await page.keyboard.press('Escape')
    const long = Array.from(
      { length: 30 },
      (_, n) => '第 ' + (n + 1) + ' 行文字，用于检查长对话滚动。',
    ).join('\n\n')
    await submit(
      '写一份文件。保留说明与本机脚本。',
      long,
      [tool('exec_command', { cmd: 'pwd' })],
      '第 30 行',
    )
    assert.equal(models[0].effort, 'max')
    const answer =
      '文件已生成。\n\n**[打开网页](sandbox:/work/演示%20项目.html)** · [下载源码](sandbox:/work/demo.py) · [说明](results/notes.md) · [第 2 行](/work/demo.py#L2) · [找不到的文件](missing.txt) · [定位脚本](sandbox:/work/results/run.py) · [打开目录](results/) · ![预览图片](sandbox:/work/本机图片.png)\n\n文件在 ' +
      String.fromCharCode(96) +
      'demo.py' +
      String.fromCharCode(96) +
      ' 和 /work/results/notes.md 。\n\n[项目外](../outside) [网址](https://example.com/ok) [不可导航](javascript:alert(1))'
    await submit('给出文件链接。', answer, [], '打开网页')
    await link('打开网页').waitFor()
    assert.equal(await title.innerText(), '写一份文件')
    assert.equal(await link('项目外').count(), 0)
    assert.equal(await link('不可导航').count(), 0)
    assert((await link('网址').getAttribute('href')).startsWith('https://'))
    assert.equal(network.filter((r) => r[1] === '/api/project-file').length, 0)
    const wide = await measure('wide')
    assert(wide.body > 1080)
    await page.mouse.move(wide.w - 36, 400)
    await page.mouse.wheel(0, -590)
    await page.waitForFunction(
      () =>
        document.querySelector('.stream').scrollTop <
        document.querySelector('.stream').scrollHeight -
          document.querySelector('.stream').clientHeight -
          100,
    )
    await btn('回到底部').click()
    await btn('折叠侧栏').click()
    await page.mouse.move(wide.w - 30, 400)
    await page.mouse.wheel(0, -640)
    await btn('回到底部').waitFor()
    await btn('回到底部').click()
    await measure('collapsed')
    await btn('展开侧栏').click()
    await shot('05-chat')
    await link('打开网页').click()
    const frame = page.frameLocator('.file-html')
    await frame.getByRole('button', { name: '3000 米' }).click({ timeout: 6500 })
    await frame.getByText('答对了').waitFor()
    assert.equal(await frame.locator('body').getAttribute('data-frame'), 'isolated')
    assert.notEqual(await page.title(), 'UNSAFE')
    await shot('06-html')
    await btn('放大面板').click()
    assert(Math.abs((await side.boundingBox()).width - 1852) < 2)
    await btn('还原面板').click()
    await btn('查看源码').click()
    await side.getByText(/<!doctype html>/i).waitFor()
    await download(btn('下载文件'), html, '演示 项目.html')
    await btn('在项目中定位').click()
    await page.locator('.file-row[aria-current=true]').waitFor()
    assert.match(await page.locator('.file-row[aria-current=true]').innerText(), /演示 项目/)
    await shot('07-locate')
    await btn('进入 results').click()
    await btn('打开 notes.md').click()
    await side.getByRole('link', { name: '打开脚本' }).click()
    await side.getByText('from pathlib', { exact: false }).waitFor()
    await btn('在项目中定位').click()
    await btn('上级文件夹').click()
    await page.locator('.file-row[aria-current=true]').filter({ hasText: 'results' }).waitFor()
    await download(
      btn('下载 测试数据.bin'),
      readFileSync(join(root, '测试数据.bin')),
      '测试数据.bin',
    )
    await btn('打开 空文件.txt').click()
    await side.getByText('这是一个空文件').waitFor()
    await btn('关闭项目文件').click()
    await download(link('下载源码'), py, 'demo.py')
    await btn('关闭项目文件').click()
    await link('定位脚本').click()
    await side.locator('.file-row[aria-current=true]').filter({ hasText: 'run.py' }).waitFor()
    await btn('关闭项目文件').click()
    await link('预览图片').click()
    await side.getByRole('img', { name: '本机图片.png' }).waitFor()
    await page.waitForFunction(() => document.querySelector('.file-image img')?.naturalWidth === 1)
    await btn('关闭项目文件').click()
    await link('打开目录').click()
    await btn('打开 notes.md').waitFor()
    await btn('关闭项目文件').click()
    await link('第 2 行').click()
    await side.locator('mark').filter({ hasText: 'hello 项目' }).waitFor()
    await btn('关闭项目文件').click()
    await link('找不到的文件').click()
    await side.getByRole('alert').waitFor()
    await btn('关闭项目文件').click()
    await btn('重命名对话').click()
    await page.getByLabel('对话标题').fill('文件操作验收')
    await btn('保存').click()
    await page.locator('.chat-title').getByText('文件操作验收').waitFor()
    await page.locator('.message-actions').last().getByRole('button', { name: '复制回复' }).click()
    await page.locator('.message-actions').last().getByRole('button', { name: '已复制' }).waitFor()
    await page.locator('.message-actions').last().getByRole('button', { name: '引用回复' }).click()
    assert.match(await composer.inputValue(), /^> 文件/)
    await composer.fill('')
    const oldHash = new URL(page.url()).hash
    const pathHash = await link('打开网页').getAttribute('href')
    const nFiles = network.filter((r) => r[1] === '/api/project-file').length
    await restart(pathHash)
    await side
      .locator('.file-row[aria-current=true]')
      .filter({ hasText: '演示 项目.html' })
      .waitFor()
    assert.equal(network.filter((r) => r[1] === '/api/project-file').length, nFiles)
    await btn('关闭项目文件').click()
    await page.locator('.chat-title').getByText('文件操作验收').waitFor()
    await link('打开网页').waitFor()
    await sizes(12)
    const small = await measure('size12')
    await sizes(22)
    const large = await measure('size22')
    assert(large.sizes.every((n, i) => n > small.sizes[i]))
    assert.equal(large.sizes[2], 22)
    await btn('选择模型').click()
    await measure('largeMenu')
    await page.keyboard.press('Escape')
    for (const width of [1151, 960, 871, 870, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 810 })
      await measure('w' + width)
      if (width <= 390) {
        await btn('选择模型').click()
        await measure('menu' + width)
        await shot('08-mobile-' + width)
        await page.keyboard.press('Escape')
        await btn('重命名对话').click()
        await btn('取消').click()
        await btn('项目文件').click()
        await btn('进入 results').waitFor()
        await side.getByRole('searchbox').fill('demo')
        await btn('打开 demo.py').waitFor()
        await page.locator('.file-count').getByText('1 项', { exact: true }).waitFor()
        await btn('打开 demo.py').click()
        await side.getByText('from pathlib', { exact: false }).waitFor()
        assert((await side.boundingBox()).width <= width)
        await btn('关闭项目文件').click()
      }
    }
    await page.setViewportSize({ width: 1550, height: 960 })
    await sizes(18)
    await page
      .locator('.message-actions')
      .last()
      .getByRole('button', { name: '重新生成回复' })
      .click()
    await btn('取消').click()
    assert.equal(new URL(page.url()).hash, oldHash)
    const pending = page.locator('.msg.you').last()
    await pending.hover()
    await pending.getByRole('button', { name: '编辑并重新发送' }).click()
    await page.getByLabel('重新发送的消息').fill('这是新的分支')
    await queue('收到分支')
    await btn('在新分支发送').click()
    await page.getByText('收到分支', { exact: true }).waitFor()
    assert.notEqual(new URL(page.url()).hash, oldHash)
    assert(!JSON.stringify(models.at(-1).input).includes('给出文件链接'))
    assert(JSON.stringify(models.at(-1).input).includes('写一份文件'))
    await page.locator('.thread-item').filter({ hasText: '文件操作验收' }).click()
    await link('打开网页').waitFor()
    assert.equal(new URL(page.url()).hash, oldHash)
    // An explicit retry must not overwrite the source thread or its unsent draft.
    await composer.fill('只保留在原对话的草稿')
    await page
      .locator('.message-actions')
      .last()
      .getByRole('button', { name: '重新生成回复' })
      .click()
    assert.equal(await page.getByLabel('重新发送的消息').inputValue(), '给出文件链接。')
    await shot('09-retry')
    await queue('这是重新生成的答复')
    await btn('在新分支发送').click()
    await page.getByText('这是重新生成的答复', { exact: true }).waitFor()
    assert.notEqual(new URL(page.url()).hash, oldHash)
    assert.equal(await composer.inputValue(), '')
    assert(!JSON.stringify(models.at(-1).input).includes('只保留在原对话的草稿'))
    assert(JSON.stringify(models.at(-1).input).includes('给出文件链接'))
    await page.locator('.thread-item').filter({ hasText: '文件操作验收' }).click()
    await link('打开网页').waitFor()
    assert.equal(await composer.inputValue(), '只保留在原对话的草稿')
    assert.equal(await page.getByText('这是重新生成的答复', { exact: true }).count(), 0)
    assert.equal(new URL(page.url()).hash, oldHash)
    await btn('重命名 文件操作验收').click()
    await btn('恢复自动标题').click()
    await page.locator('.chat-title').getByText('写一份文件', { exact: true }).waitFor()
    await shot('10-title')
    console.log('RETRY AND DRAFT PROTECTION PASSED')
    await btn('新对话').click()
    await page.getByRole('heading', { name: '我们要在 lab 中做什么？' }).waitFor()
    await btn('新建独立对话').click()
    await page.getByRole('heading', { name: '我们要做什么？' }).waitFor()
    await composer.waitFor()
    assert(await composer.evaluate((el) => el === document.activeElement))
    assert.deepEqual(outside, [])
    writeFileSync(join(dir, 'layout.json'), JSON.stringify(metrics, null, 2))
    console.log('ALL UI CHECKS PASSED')
  },
)

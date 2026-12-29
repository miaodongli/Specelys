import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  renameSync,
  realpathSync,
  readFileSync,
  rmSync,
  truncateSync,
  readdirSync,
} from 'node:fs'
import { library, projectFile, prepareContext, remember, persistOutput } from '../agent/library.mjs'

function setup(t) {
  const parent = realpathSync(tmpdir())
  const home = mkdtempSync(join(parent, 'sps-files-'))
  const old = process.env.HOME
  process.env.HOME = home
  const root = join(home, 'demo')
  mkdirSync(root)
  const id = library({ action: 'addProject', path: root }).id
  t.after(() => {
    process.env.HOME = old
    assert.equal(dirname(realpathSync(home)), parent)
    rmSync(home, { recursive: true })
  })
  return {
    home,
    root,
    id,
    list: (path = '', params = {}) =>
      library({ action: 'listFiles', projectId: id, path, ...params }),
    read: (path, params = {}) => projectFile({ projectId: id, path, ...params }),
  }
}

test('项目导航只列一层，支持空文件、中文、空格和命中分页定位', async (t) => {
  const { root, list, read } = setup(t)
  const dir = join(root, '输出')
  mkdirSync(dir)
  writeFileSync(join(dir, '中文 #1%.html'), '<b>示例</b>')
  writeFileSync(join(dir, '空.txt'), '')
  writeFileSync(join(root, '图.png'), Buffer.from([0, 1, 255]))
  assert.deepEqual(
    list().entries.map((e) => e.name),
    ['输出', '图.png'],
  )
  assert.equal(list().entries[0].kind, 'directory')
  assert.equal(list('输出').total, 2)
  assert.equal((await read('输出/中文 #1%.html')).toString(), '<b>示例</b>')
  assert.equal((await read('输出/空.txt')).length, 0)
  assert.deepEqual(await read('图.png'), Buffer.from([0, 1, 255]))
  for (let i = 0; i < 242; i++) writeFileSync(join(root, 'test-' + i + '.txt'), 'sample')
  const last = list('', { locate: 'test-239.txt' })
  assert.ok(last.offset > 0)
  assert.ok(last.entries.some((e) => e.name === 'test-239.txt'))
  assert.deepEqual(
    list('', { query: 'test-88' }).entries.map((e) => e.name),
    ['test-88.txt'],
  )
  assert.throws(() => list('', { locate: 'missing' }))
  assert.throws(() => list('图.png'))
  assert.equal(readdirSync(root).length, 244)
})
test('工作台快照只含布局和已核实的工程引用，换文件不重开，冲突不覆盖', async (t) => {
  const { home, root, id: projectId } = setup(t)
  const source = join(home, 'stage')
  writeFileSync(source, 'DEMO_BYTES_618')
  const plugin = 'demo'
  const saved = persistOutput({ source, plugin, projectId, path: 'drawing.dat', mode: 'save' })
  const view = () => library({ action: 'workbench', projectId })
  assert.equal(view().layout, null)
  const record = {
    action: 'workbench',
    projectId,
    layout: {
      selected: plugin,
      expanded: true,
      width: 435,
      tabs: [{ plugin, reference: saved.reference }],
    },
  }
  const write = library(record)
  assert.ok(write.etag)
  assert.deepEqual(view(), write)
  assert.throws(() => library(record), /变化/)
  const data = readFileSync(join(root, '.sps-workbench.json'), 'utf8')
  assert.doesNotMatch(data, /DEMO_BYTES_618|drawing.dat|token|chat/)
  assert.throws(() =>
    library({ ...record, etag: write.etag, layout: { ...record.layout, raw: 'do not save' } }),
  )
  const position = { x: 10, y: 20, zoom: 1.5, selection: [crypto.randomUUID()] }
  const update = (view) =>
    library({
      ...record,
      etag: write.etag,
      layout: { ...record.layout, tabs: [{ ...record.layout.tabs[0], view }] },
    })
  assert.throws(() => update({ ...position, raw: 'NEVER_COPY' }))
  assert.throws(() => update({ ...position, selection: ['secret'] }))
  assert.throws(() => update({ ...position, zoom: -1 }))
  assert.deepEqual(update(position).layout.tabs[0].view, position)
  const ref = { projectId, plugin, reference: saved.reference }
  assert.equal((await projectFile(ref)).toString(), 'DEMO_BYTES_618')
  await assert.rejects(projectFile({ ...ref, plugin: 'other' }))
  writeFileSync(join(root, 'drawing.dat'), 'CHANGED')
  await assert.rejects(projectFile(ref))
  assert.equal(library({ action: 'index' }).chats.length, 0)
})

test('项目文件读取与列表共同拒绝越界、隐藏文件、软硬链接及项目替换', async (t) => {
  const { home, root, id, list, read } = setup(t)
  writeFileSync(join(home, 'outside'), 'outside')
  symlinkSync(home, join(root, 'jump'))
  symlinkSync(join(home, 'outside'), join(root, 'readme'))
  linkSync(join(home, 'outside'), join(root, 'alias'))
  mkdirSync(join(root, 'child'))
  mkdirSync(join(root, 'child', '.ssh'))
  writeFileSync(join(root, 'child', '.ssh', 'key'), 'secret')
  writeFileSync(join(root, '.env'), 'key')
  writeFileSync(join(root, 'ok.txt'), 'safe')
  assert.deepEqual(
    list().entries.map((e) => e.name),
    ['child', 'ok.txt'],
  )
  assert.equal(list('child').entries.length, 0)
  for (const path of [
    'jump/outside',
    'readme',
    'alias',
    '.env',
    'child/.ssh/key',
    '../outside',
    '/work/ok.txt',
    '/etc/passwd',
    'C:\\file',
    'a//b',
    './ok.txt',
    '',
    null,
  ]) {
    await assert.rejects(read(path))
  }
  for (const path of ['jump', '../', '/work/child', 'child/.ssh', 'child/..', '.', '~/.ssh'])
    assert.throws(() => list(path))
  assert.throws(() => library({ action: 'listFiles', projectId: '', path: '' }))
  await assert.rejects(projectFile({ projectId: '', path: 'ok.txt' }))
  assert.throws(() => library({ action: 'projectFile', projectId: id, path: 'ok.txt' }))
  writeFileSync(join(root, 'large.html'), '')
  truncateSync(join(root, 'large.html'), 16_000_001)
  await assert.rejects(read('large.html', { preview: true }), /16 MB/)
  truncateSync(join(root, 'large.html'), 100_000_001)
  await assert.rejects(read('large.html'), /100 MB/)
  renameSync(root, root + '.old')
  mkdirSync(root)
  writeFileSync(join(root, 'ok.txt'), 'wrong')
  assert.throws(() => list(), /项目目录/)
  await assert.rejects(read('ok.txt'), /项目目录/)
})

test('短标题、改名和自动还原持久化，分支只复制实际完成的前文，不覆盖原对话', (t) => {
  const { id: projectId } = setup(t)
  const choice = { provider: 'codex', model: 'gpt-5.5' }
  const id = crypto.randomUUID()
  const chat = {
    id,
    projectId,
    ...choice,
    updated: Date.now(),
    messages: [{ role: 'you', text: '第一句。第二句。' }],
  }
  const save = () => library({ action: 'saveChat', chat })
  const context = (conversationId = id, identity = 'one') =>
    prepareContext({ ...choice, projectId, conversationId }, identity)
  assert.equal(save().title, '第一句')
  const rename = (title, expected) => library({ action: 'renameChat', id, title, expected })
  assert.throws(() => rename('  ', '第一句'))
  assert.equal(rename('我改的名', '第一句').title, '我改的名')
  assert.throws(() => rename('旧窗口', '第一句'))
  remember(context(), [chat.messages[0].text], '答复 A')
  chat.messages.push(
    { role: 'tool', text: '只在本机' },
    { role: 'agent', text: '答复 A' },
    { role: 'you', text: '再次提问' },
  )
  assert.equal(save().title, '我改的名')
  remember(context(), ['再次提问'], '答复 B')
  chat.messages.push({ role: 'agent', text: '答复 B' })
  save()
  const fork = (params = {}) =>
    library({ action: 'forkChat', id, index: 3, length: 5, ...choice, ...params })
  const branch = fork()
  assert.notEqual(branch.id, id)
  assert.deepEqual(branch.messages, chat.messages.slice(0, 3))
  assert.deepEqual(
    context(branch.id).pairs.map((p) => p.answer),
    ['答复 A'],
  )
  assert.equal(context(branch.id, 'other').pairs.length, 0)
  assert.equal(context().pairs.length, 2)
  assert.throws(() => fork({ length: 3 }))
  assert.throws(() => fork({ index: 1 }))
  assert.equal(fork({ index: 0 }).messages.length, 0)
  assert.deepEqual(library({ action: 'readChat', id }).messages, chat.messages)
  assert.equal(rename(null, '我改的名').title, '第一句')
})

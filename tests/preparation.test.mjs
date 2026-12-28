import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  linkSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  statfsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Workspace } from '../agent/artifacts.mjs'
import { ProjectView } from '../agent/project-view.mjs'
import { ordinaryContent } from '../agent/identify.mjs'

function fixture(t) {
  const parent = realpathSync(tmpdir())
  const root = mkdtempSync(join(parent, 'sps-prepare-'))
  const project = new Workspace(root)
  const view = new ProjectView(project, () => {})
  t.after(() => {
    view.close()
    project.close()
    assert.equal(dirname(realpathSync(root)), parent)
    rmSync(root, { recursive: true })
  })
  const put = (path, data = '# helper\n') => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), data)
  }
  return { root, view, put, copied: (path) => existsSync(join(view.shell.path, path)) }
}

// A synchronous busy loop also stalls node:test's timeout. Keep the deadline in the parent.
test('隔离检查能在限时内处理长数字常量和带缩进的 Python 列表', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict'
    import { ordinaryContent } from './agent/identify.mjs'
    const line = '    ' + Array.from({length:24}, (_, i) => i + 10).join(', ') + ','
    const source = Buffer.from('ids = [\\n' + (line + '\\n').repeat(200) + ']\\n')
    assert.equal(ordinaryContent('constants.py',source), true)
  `,
    ],
    { timeout: 2000, encoding: 'utf8' },
  )
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
})

test('建立工作副本时跳过嵌套虚拟环境和依赖，保留同名普通源码目录', (t) => {
  const { view, put, copied } = fixture(t)
  const dependencies = [
    'sub/.venv/a.py',
    'sub/lib/site-packages/pkg/b.py',
    'tools/custom/lib/c.py',
    'sub/node_modules/mod/a.js',
    'sub/conda/lib/pkg.py',
  ]
  put('tools/custom/pyvenv.cfg', 'home = /usr/bin')
  put('sub/conda/conda-meta/history')
  for (const path of dependencies) put(path)
  put('env/config.py')
  put('main.py')
  view.refresh()
  for (const path of dependencies) assert.equal(copied(path), false, path)
  assert.ok(copied('env/config.py'))
  assert.ok(copied('main.py'))
})

test('同一会话只复查变化的副本，目录未变也能撤掉原地改成数据的文件', async (t) => {
  const { root, view, put, copied } = fixture(t)
  put('src/guide.md', 'ordinary\n')
  put('src/keep.py')
  put('source.vms', 'LOCAL_SENTINEL')
  put('matrix.txt', '1.5,2.3\n')
  // Simulate a settled directory independent of the filesystem timestamp resolution.
  await new Promise((resolve) => setTimeout(resolve, 1100))
  const first = view.refresh()
  assert.equal(first.read, 3)
  const warm = view.refresh()
  assert.equal(warm.read, 0)
  assert.equal(warm.reused, 4)
  if ([0xef53, 0x01021994].includes(statfsSync(root).type)) {
    assert.equal(warm.cachedDirectories, 2)
    assert.equal(warm.listed, 0)
  }
  put('src/guide.md', '2.3,1.12\n')
  assert.equal(view.refresh().read, 1)
  assert.equal(copied('src/guide.md'), false)
  assert.equal(copied('src/keep.py'), true)
  assert.equal(copied('matrix.txt'), false)
  assert.equal(copied('source.vms'), false)
  put('src/new.py')
  assert.equal(view.refresh().read, 1)
  assert.ok(copied('src/new.py'))
  put('src/pyvenv.cfg')
  view.refresh()
  assert.equal(copied('src/new.py'), false)
  assert.equal(copied('src/keep.py'), false)
  assert.ok(existsSync(join(root, 'src/new.py')))
  assert.equal(
    view.catalog().files.some((row) => row.path.startsWith('src/')),
    false,
  )
})
test('复用不能越过本地标记、删除、硬链接、软链接和版本变化', (t) => {
  const { root, view, put, copied } = fixture(t)
  for (const file of ['soft.py', 'hard.py', 'ignore.py', 'gone.py', 'keep.py']) put(file)
  put('raw.bin', 'never expose this')
  view.refresh()
  unlinkSync(join(root, 'soft.py'))
  symlinkSync(join(root, 'raw.bin'), join(root, 'soft.py'))
  linkSync(join(root, 'hard.py'), join(root, 'other.py'))
  unlinkSync(join(root, 'gone.py'))
  writeFileSync(join(view.shell.path, 'keep.py'), 'copied file changed')
  const { ino } = statSync(join(root, 'ignore.py'), { bigint: true })
  view.refresh((fn) => fn((st) => st.ino === ino))
  for (const file of ['soft.py', 'hard.py', 'other.py', 'ignore.py', 'gone.py', 'raw.bin'])
    assert.equal(copied(file), false, file)
  assert.equal(readFileSync(join(view.shell.path, 'keep.py'), 'utf8'), '# helper\n')
})
test('数值行的符号、指数、不同分隔符和伪装后缀仍被拦截', () => {
  for (const eol of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    for (const sep of ['\t', ' ', '  ', ',', ';', ' ;\t, ']) {
      for (const value of ['1', '1.', '.45', '+.7', '-1E-2', '−3.4D+012', '01.e-4']) {
        const body = Buffer.from('note' + eol + '  ' + value + sep + '-2.1d5\t' + eol)
        assert.equal(ordinaryContent('notes.md', body), false)
      }
    }
  }
  for (const ext of ['md', 'txt', 'js', 'py', 'json']) {
    assert.equal(ordinaryContent('guide.' + ext, Buffer.from('x,y\n−1.5E-4; 2.7\n')), false, ext)
  }
})

test('真实换行和转义换行的表格都不能进入工作副本', (t) => {
  const { view, put, copied } = fixture(t)
  put('one.md', '1.2,3.4\\n5.6,7.8\\nSCIENCE_NEVER_VISIBLE')
  put('two.md', 'X,Y\n1.2,3.4\n5.6,7.8\nSCIENCE_NEVER_VISIBLE')
  put('three.md', 'X,Y\\r\\n1.2\\t3.4\\r\\n5.6\\t7.8\\r\\nSCIENCE_NEVER_VISIBLE')
  put('four.py', 'x,y\n1.2,3.4')
  put('five.md', '1.2,3.4,\n5.6,7.8,')
  put('six.py', 'x,y\\n1.2,3.4\\n5.6,7.8')
  view.refresh()
  for (const name of ['one.md', 'two.md', 'three.md', 'four.py', 'five.md', 'six.py'])
    assert.equal(copied(name), false, name)
})

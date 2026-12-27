import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectTarget, viewKind, displayFilePath } from '../web/src/projectPath.ts'

test('兼容旧回复、相对地址和本项目内的绝对路径，保留中文文件名和行号', () => {
  const t = (p) => projectTarget(p, '/home/test/lab')
  for (const path of [
    'sandbox:/work/红外识峰.html',
    '/work/红外识峰.html',
    './红外识峰.html',
    '红外识峰.html',
    '/home/test/lab/红外识峰.html',
  ])
    assert.deepEqual(t(path), { path: '红外识峰.html' })
  assert.deepEqual(t('results/%E5%B3%B0%20%23%25.py#L22'), { path: 'results/峰 #%.py', line: 22 })
  assert.deepEqual(t('sandbox:/work/文件夹/'), { path: '文件夹', folder: true })
  assert.deepEqual(t('/work/'), { path: '', folder: true })
  assert.deepEqual(projectTarget('main.tsx:15:8', '/home/test/lab', true), {
    path: 'main.tsx',
    line: 15,
  })
  for (const bad of [
    'https://example.com/',
    'javascript:void(0)',
    '//host/other',
    'a/../b',
    '/%2fetc',
    '/root/file',
    '../a',
    'file:///tmp/file',
    '/work/.ssh/key',
    './%2e%2e/x',
    'a%00b',
    'C:\\foo',
    '/home/test/lab2/file.py',
    'a//b',
    '%gg',
    'sandbox:/mnt/data/file',
  ])
    assert.equal(t(bad), undefined, bad)
  assert.equal(projectTarget('file.txt', ''), undefined)
  assert.equal(projectTarget('python file.py --arg', '/work', true), undefined)
  assert.equal(projectTarget('python file.py', '/work', true), undefined)
  assert.equal(projectTarget('/work/doc 1.md', '/work', true).path, 'doc 1.md')
  assert.equal(
    displayFilePath({ path: '/mnt/d/lab', displayPath: 'D:\\lab' }, 'nested/a.py'),
    'D:\\lab\\nested\\a.py',
  )
  assert.equal(displayFilePath({ path: '/home/lab' }, 'nested/a.py'), '/home/lab/nested/a.py')
  assert.equal(viewKind('report.html'), 'html')
  assert.equal(viewKind('project.plugin.json'), 'other')
})

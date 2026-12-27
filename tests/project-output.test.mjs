import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  symlinkSync,
  linkSync,
  renameSync,
  realpathSync,
} from 'node:fs'
import { Workspace, writeOutput } from '../agent/artifacts.mjs'

function folder(t) {
  const base = realpathSync(tmpdir()),
    root = mkdtempSync(join(base, 'sps-save-check-'))
  const project = join(root, 'project')
  const input = join(root, 'temp')
  mkdirSync(project)
  mkdirSync(join(project, '结果'))
  writeFileSync(input, 'document')
  const w = new Workspace(project)
  const secret = join(project, '.ssh')
  mkdirSync(secret)
  w.protect([secret])
  t.after(() => {
    w.close()
    assert.equal(realpathSync(root), root)
    assert.equal(dirname(root), base)
    rmSync(root, { recursive: true })
  })
  const save = (name, expected, check = () => {}) => writeOutput(w, name, input, expected, check)
  return { root, project, save }
}
test('保存只落在所选项目。覆盖确认须匹配被确认的文件版本，取消和竞争均无残留', (t) => {
  const { project, save } = folder(t)
  const name = '结果/对照.shape'
  const dest = join(project, name)
  assert.deepEqual(save(name), { saved: true, path: dest })
  assert.equal(readFileSync(dest, 'utf8'), 'document')
  writeFileSync(dest, 'manual')
  const { version, conflict } = save(name)
  assert(conflict && version)
  assert.equal(readFileSync(dest, 'utf8'), 'manual')
  writeFileSync(dest, 'new revision')
  const second = save(name, version)
  assert(second.conflict && second.version !== version)
  assert.equal(readFileSync(dest, 'utf8'), 'new revision')
  assert(save(name, second.version, () => writeFileSync(dest, 'another program')).conflict)
  assert.equal(readFileSync(dest, 'utf8'), 'another program')
  assert(save(name, save(name).version).saved)
  assert.equal(readFileSync(dest, 'utf8'), 'document')
  const token = save(name).version
  unlinkSync(dest)
  assert(save(name, token).conflict)
  assert.deepEqual(readdirSync(dirname(dest)), [])
})
test('拒绝跨项目输出、软硬链接、被整体替换的项目目录和写入中的父目录替换', (t) => {
  const { root, project, save } = folder(t)
  const keep = join(root, 'keep')
  writeFileSync(keep, 'unchanged')
  symlinkSync(keep, join(project, 'alias'))
  symlinkSync(root, join(project, 'alias-dir'))
  linkSync(keep, join(project, 'link'))
  for (const name of [
    '.ssh/key',
    '../keep',
    'alias-dir/keep',
    'alias',
    'link',
    '/etc/file',
    'C:\\some',
    '结果/',
    '结果/file/.',
    '不存在/x',
  ])
    assert.throws(() => save(name))
  assert.throws(() =>
    save('结果/file', undefined, () => {
      renameSync(join(project, '结果'), join(root, 'moved'))
      mkdirSync(join(project, '结果'))
    }),
  )
  assert.deepEqual(readdirSync(join(root, 'moved')), [])
  assert.deepEqual(readdirSync(join(project, '结果')), [])
  renameSync(project, project + '-old')
  mkdirSync(project)
  assert.throws(() => save('test'))
  assert.deepEqual(readdirSync(project), [])
  assert.equal(readFileSync(keep, 'utf8'), 'unchanged')
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { contextView } from '../web/src/context.ts'

test('窗口百分比能分辨低于 1% 的增长，已用和剩余取同一份估算', () => {
  const read = (used) => contextView(used, 256000)
  assert.deepEqual(
    [0, 346, 545, 1103, 1489, 1704, 79360].map((n) => read(n).label),
    ['0%', '0.14%', '0.21%', '0.43%', '0.58%', '0.67%', '31%'],
  )
  assert.equal(read(1704).remaining, '99.33%')
  assert.equal(read(1704).amount, '已用约 1,704 标记，共 256k')
  assert.equal(read(79360).remaining, '69%')
  assert.equal(read(1).label, '<0.01%')
  assert.equal(read(1).remaining, '>99.99%')
  assert.equal(read(255999).remaining, '<0.01%')
  assert.equal(read(256000).remaining, '0%')
  assert.equal(read(279000).remaining, '0%')
  assert.equal(read(279000).width, 100)
})

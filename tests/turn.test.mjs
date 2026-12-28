import assert from 'node:assert/strict'
import test from 'node:test'
import { switchEffort } from '../web/src/library.ts'
import { Turn, nextThinking, thinkingLabels } from '../web/src/turn.ts'

test('换模型时保留支持的档位，否则按强度排序取最高，未公开档位不臆造', () => {
  const model = { efforts: ['high', 'low', 'none', 'medium'] }
  assert.equal(switchEffort('max', model), 'high')
  assert.equal(switchEffort('low', model), 'low')
  assert.equal(switchEffort('none', model), 'none')
  assert.equal(switchEffort('max', { efforts: ['medium', 'xhigh', 'high', 'ultra'] }), 'xhigh')
  assert.equal(switchEffort('max', { efforts: [] }), undefined)
  assert.equal(switchEffort(undefined, model), undefined)
})
test('运行中每次换一句提示，取消当前任务不会影响另一条聊天的控制器与队列', () => {
  for (const label of thinkingLabels)
    for (const x of [0, 0.35, 0.95]) {
      const value = nextThinking(label, () => x)
      assert.notEqual(value, label)
      assert.ok(thinkingLabels.includes(value))
    }
  const a = new Turn('a', 'project'),
    b = new Turn('b', 'project')
  a.request = new AbortController()
  b.request = new AbortController()
  a.supplement = new AbortController()
  b.supplement = new AbortController()
  a.queued.push('first')
  b.queued.push('second')
  a.preparing = true
  a.partial = 'A'
  b.partial = 'B'
  a.draft = 'left'
  b.draft = 'right'
  a.cancel()
  assert.equal(a.request.signal.aborted, true)
  assert.equal(a.supplement.signal.aborted, true)
  assert.equal(b.request.signal.aborted, false)
  assert.equal(b.supplement.signal.aborted, false)
  a.finish()
  assert.equal(a.preparing, false)
  assert.equal(a.partial, '')
  assert.equal(b.partial, 'B')
  assert.equal(a.draft, 'left')
  assert.equal(b.draft, 'right')
  assert.deepEqual(a.queued, [])
  assert.deepEqual(b.queued, ['second'])
})

import { isActivity, promptIndices } from '../web/src/activities.ts'
test('既有插件提示也折叠，保留回复操作，普通错误仍然可见', () => {
  const messages = [
    { role: 'you', text: '打开' },
    { role: 'summary', text: '正在查询' },
    { role: 'error', text: 'demo · read · 请先导入文件' },
    { role: 'tool', text: 'demo · open · 完成' },
    { role: 'agent', text: '已完成' },
    { role: 'error', text: '任务已停止' },
  ]
  assert.deepEqual(
    messages.map((m) => isActivity(m)),
    [false, true, true, true, false, false],
  )
  assert.deepEqual(promptIndices(messages), [0, 0, 0, 0, 0, -1])
})

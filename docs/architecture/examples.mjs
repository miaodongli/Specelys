import assert from 'node:assert/strict'
const cases = [
  { plugin: 'ghostftir', operation: 'peaks', params: { ids: ['B'], minSpacing: 10 } },
  { plugin: 'arrows', operation: 'reverse', params: { target: 'selected' } },
]
for (const call of cases) {
  assert.deepEqual(Object.keys(call), ['plugin', 'operation', 'params'])
  const result = { ok: true, code: 'ok', summary: '操作完成', version: 3, resultId: 'v3' }
  assert.ok(!('data' in result))
  const read = { ...call, operation: 'read', params: { resultId: result.resultId, offset: 0 } }
  console.log(JSON.stringify({ call, result, read }))
}

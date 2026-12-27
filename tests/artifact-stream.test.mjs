import test from 'node:test'
import assert from 'node:assert/strict'
import { OutputFiles } from '../web/src/session.ts'
import { context, receipt } from '../agent/contract.mjs'

const call = (id, files) => ({
  kind: 'call',
  tool: 'plugin_call',
  id,
  args: { files, plugin: 'example', operation: 'load' },
})
const encode = (data) => Buffer.from(data).toString('base64')

test('分块生成文件按工具调用和序号组装，字节只给本机插件使用', async () => {
  const transfers = new OutputFiles()
  const large = Buffer.alloc(96 * 1024, 171)
  transfers.add('a', 0, encode(large))
  transfers.add('b', 0, encode('other'))
  transfers.add('a', 0, encode('tail'))
  transfers.add('a', 1, encode('second'))
  const sources = transfers.take(call('a', ['自建 文件.csv', 'sample.txt']))
  assert.equal(sources.length, 2)
  assert(sources.every((s) => s instanceof File))
  assert.equal(sources[0].name, '自建 文件.csv')
  assert.deepEqual(
    Buffer.from(await sources[0].arrayBuffer()),
    Buffer.concat([large, Buffer.from('tail')]),
  )
  assert.equal(await sources[1].text(), 'second')
  assert.equal(await transfers.take(call('b', ['also.csv']))[0].text(), 'other')
  assert.equal(transfers.take({ tool: 'plugin_discover', id: 'c', args: {} }), undefined)
  const state = {
    input: 'generated',
    count: 2,
    hidden: [],
    drawn: true,
    files: sources,
    filename: 'secret.csv',
  }
  const safe = context(state)
  assert.deepEqual(safe, { plugins: [] })
  assert.deepEqual(receipt({ ok: true, code: 'ok', state, files: sources }), {
    ok: true,
    code: 'ok',
  })
  assert(!Object.hasOwn(safe, 'files') && !Object.hasOwn(safe, 'filename'))
})

test('不完整的生成内容不允许回退使用工作台原有附件', () => {
  const transfers = new OutputFiles()
  assert.throws(() => transfers.add('call', -1, encode('x')))
  assert.throws(() => transfers.add('call', 0, encode(Buffer.alloc(96 * 1024 + 1))))
  assert.throws(() => transfers.take(call('missing', ['test.csv'])))
  transfers.add('call', 0, encode('abc'))
  assert.throws(() => transfers.take(call('call', ['a.csv', 'b.csv'])))
  for (const name of ['../else.csv', 'D:\\folder\\test.csv', '\0.csv']) {
    assert.throws(() => transfers.take(call('call', [name])))
  }
  assert.throws(() => transfers.take({ ...call('call', ['a.csv']), tool: 'plugin_discover' }))
})

test('单个调用超过 Z 后仍按提交顺序组装全部文件', async () => {
  const transfers = new OutputFiles()
  const files = Array.from({ length: 53 }, (_, i) => i + '.csv')
  files.forEach((name, index) => transfers.add('many', index, encode(name)))
  const received = transfers.take(call('many', files))
  assert.deepEqual(await Promise.all(received.map((file) => file.text())), files)
})

test('保留用户指定的文件名且不接受伪造的来源', async () => {
  const transfers = new OutputFiles()
  transfers.add('orig', 0, encode('synthetic only'))
  const item = call('orig', ['example.csv'])
  item.args.origin = 'project'
  const [source] = transfers.take(item)
  assert.equal(source.name, 'example.csv')
  transfers.add('orig', 0, encode('bad'))
  item.args.origin = 'external'
  assert.throws(() => transfers.take(item))
  assert.equal(await source.text(), 'synthetic only')
})

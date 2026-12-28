import { test } from 'node:test'
import assert from 'node:assert/strict'
import { safeError } from '../agent/codex/runtime.mjs'
import { ask } from '../web/src/session.ts'
import { request } from '../web/src/library.ts'

test('只显示已知供应商状态或网络分类，不透传服务正文、路径、密钥和请求编号', () => {
  for (const [error, expected] of [
    [{ message: 'HTTP 401 Unauthorized' }, /供应商.*401.*鉴权/],
    [
      {
        message: 'responseStreamDisconnected',
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
      },
      /供应商.*429.*频繁/,
    ],
    [{ message: 'unexpected status 503 Service Unavailable' }, /供应商.*503/],
    [{ message: 'unknown', codexErrorInfo: 'modelNotFound' }, /供应商.*模型/],
    [{ message: 'error sending request for url' }, /连接模型服务失败/],
    [
      {
        message: 'request id abc401xyz',
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } },
      },
      /连接模型服务失败/,
    ],
    [{ message: 'dns failure request id 401002' }, /连接模型服务失败/],
    [{ message: 'HTTP 403', codexErrorInfo: 'unauthorized' }, /供应商.*403/],
  ]) {
    const text = safeError({
      ...error,
      message: error.message + ' SECRET_MARK /home/private/report.txt',
    })
    assert.match(text, expected)
    assert.doesNotMatch(text, /SECRET_MARK|private|401002|abc401|sps web/)
  }
})

const run = (signal, onUpdate = () => {}) =>
  ask(
    { provider: 'openai' },
    'test',
    'id',
    { plugins: [] },
    signal,
    async () => ({ ok: true, code: 'ok' }),
    onUpdate,
  )
test('浏览器连接错误与处理回调自身的异常分开，停止不会伪装成网络错误', async (t) => {
  const ctrl = new AbortController()
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch')
  })
  await assert.rejects(run(ctrl.signal), /本机服务.*连接|连接.*本机服务/)
  await assert.rejects(request({ action: 'list' }), /本机服务.*连接|连接.*本机服务/)
  mock.mock.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.error(new TypeError('network'))
          },
        }),
      ),
  )
  await assert.rejects(run(ctrl.signal), /本机服务.*连接|连接.*本机服务/)
  mock.mock.mockImplementation(async () => new Response('{"kind":"progress","text":"ok"}\n'))
  await assert.rejects(
    run(ctrl.signal, () => {
      throw new TypeError('local-render')
    }),
    /local-render/,
  )
  mock.mock.mockImplementation(async () => {
    throw new TypeError('failed')
  })
  ctrl.abort()
  await assert.rejects(run(ctrl.signal), { name: 'AbortError' })
})
test('项目准备进度是临时状态，恢复后可收到模型回答', async (t) => {
  const events = []
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        '{"kind":"workspace","active":true}\n{"kind":"workspace","active":false}\n{"kind":"answer","text":"done"}\n',
      ),
  )
  assert.equal(await run(new AbortController().signal, (e) => events.push(e)), 'done')
  assert.deepEqual(events, [
    { kind: 'workspace', active: true },
    { kind: 'workspace', active: false },
  ])
})

test('供应商仅返回错误 JSON 时保留类型，不猜 HTTP 状态，也不泄露错误正文', () => {
  const message = JSON.stringify({
    error: { type: 'invalid_request_error', message: 'SECRET HTTP 401' },
  })
  const shown = safeError({ message, codexErrorInfo: 'other' })
  assert.match(shown, /供应商拒绝了请求.*请求格式/)
  assert.doesNotMatch(shown, /401|SECRET/)
})

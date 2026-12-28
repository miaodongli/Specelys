// A wire adapter, not a tool runner. One request from the bundled Core makes
// exactly one metered API call. Only Core can schedule tools or another turn.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { metered, presets, PublicError } from '../providers.mjs'

const maxBytes = 16 * 1024 * 1024
const digest = (s) => createHash('sha256').update(s).digest('hex')
function asText(v) {
  if (typeof v === 'string') return v
  if (!Array.isArray(v)) throw Error('text only')
  return v
    .map((p) => {
      if (!['input_text', 'output_text', 'text'].includes(p?.type) || typeof p.text !== 'string')
        throw Error('text only')
      return p.text
    })
    .join('\n')
}
const validTool = (name) => typeof name === 'string' && /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(name)

function toolsOf(tools) {
  const result = []
  for (const tool of tools) {
    if (!validTool(tool.name)) continue
    if (tool.type === 'function')
      result.push({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })
    else if (tool.type === 'custom' && tool.name === 'apply_patch')
      result.push({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: {
            type: 'object',
            properties: { input: { type: 'string' } },
            required: ['input'],
            additionalProperties: false,
          },
        },
      })
  }
  return result
}

export function toChat(request, model, previous = new Map()) {
  if (request.model !== model || !Array.isArray(request.input))
    throw Error('model or input mismatch')
  const system = request.instructions ? [asText(request.instructions)] : []
  const messages = []
  for (const item of request.input) {
    const type = item.type ?? 'message'
    if (type === 'reasoning') continue
    if (type === 'message') {
      const content = asText(item.content)
      if (['developer', 'system'].includes(item.role)) {
        if (messages.length) messages.push({ role: 'user', content: '[SPS]\n' + content })
        else system.push(content)
      } else if (item.role === 'assistant' || item.role === 'user') {
        const m = { role: item.role, content }
        if (item.role === 'assistant') m.reasoning_content = previous.get(digest(content))
        messages.push(m)
      } else throw Error('unsupported role')
    } else if (type === 'function_call' || type === 'custom_tool_call') {
      if (!validTool(item.name) || !item.call_id) throw Error('invalid function')
      let assistant = messages.at(-1)
      if (assistant?.role !== 'assistant') {
        assistant = { role: 'assistant', content: '' }
        messages.push(assistant)
      }
      assistant.reasoning_content ??= previous.get(item.call_id)
      const calls = (assistant.tool_calls ??= [])
      calls.push({
        id: item.call_id,
        type: 'function',
        function: {
          name: item.name,
          arguments:
            type === 'custom_tool_call' ? JSON.stringify({ input: item.input }) : item.arguments,
        },
      })
    } else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
      messages.push({ role: 'tool', tool_call_id: item.call_id, content: asText(item.output) })
    } else throw Error('unsupported item')
  }
  if (system.length) messages.unshift({ role: 'system', content: system.join('\n\n') })
  const tools = toolsOf(request.tools ?? [])
  return {
    model,
    messages,
    stream: true,
    ...(tools.length ? { tools } : {}),
    ...(request.reasoning?.effort ? { reasoning_effort: request.reasoning.effort } : {}),
  }
}

async function body(readable) {
  let n = 0
  const chunks = []
  for await (const chunk of readable) {
    n += chunk.byteLength
    if (n > maxBytes) throw Error('too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function* packets(response) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    yield await body(response.body)
    return
  }
  let n = 0,
    buffer = ''
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    n += chunk.byteLength
    if (n > maxBytes) throw Error('too large')
    buffer += decoder.decode(chunk, { stream: true })
    let end
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      if (data) yield JSON.parse(data)
    }
  }
  buffer = (buffer + decoder.decode()).trim()
  if (buffer.startsWith('data:') && buffer.slice(5).trim() !== '[DONE]')
    yield JSON.parse(buffer.slice(5))
}

async function streamReply(res, response, request, previous) {
  const id = 'resp_' + randomUUID(),
    mid = 'msg_' + randomUUID()
  const output = [],
    calls = new Map()
  let seq = 0,
    content = '',
    thinking = '',
    ended = false,
    usage
  const event = (type, fields) =>
    res.write('data: ' + JSON.stringify({ type, sequence_number: seq++, ...fields }) + '\n\n')
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  event('response.created', {
    response: { id, model: request.model, status: 'in_progress', output: [] },
  })
  for await (const packet of packets(response)) {
    if (packet.error) throw Error('provider error')
    const choice = packet.choices?.[0]
    if (packet.usage)
      usage = {
        input_tokens: packet.usage.prompt_tokens ?? 0,
        output_tokens: packet.usage.completion_tokens ?? 0,
        total_tokens: packet.usage.total_tokens ?? 0,
      }
    if (!choice) continue
    const delta = choice.delta ?? choice.message ?? {}
    // Some providers require their own reasoning on subsequent tool turns.
    // Keep it in this session's RAM only. Never turn it into text or a summary.
    if (typeof delta.reasoning_content === 'string') thinking += delta.reasoning_content
    if (typeof delta.content === 'string' && delta.content) {
      if (!content) {
        event('response.output_item.added', {
          output_index: 0,
          item: { type: 'message', id: mid, role: 'assistant', status: 'in_progress', content: [] },
        })
        event('response.content_part.added', {
          output_index: 0,
          content_index: 0,
          item_id: mid,
          part: { type: 'output_text', text: '', annotations: [] },
        })
      }
      content += delta.content
      event('response.output_text.delta', {
        output_index: 0,
        content_index: 0,
        item_id: mid,
        delta: delta.content,
      })
    }
    for (const [index, t] of (delta.tool_calls ?? []).entries()) {
      const i = t.index ?? index
      if (!Number.isInteger(i) || i < 0 || i >= 128) throw Error('invalid index')
      const call = calls.get(i) ?? { name: '', args: '' }
      if (t.id) call.id = t.id
      if (t.function?.name) call.name += t.function.name
      if (t.function?.arguments) call.args += t.function.arguments
      calls.set(i, call)
    }
    if (choice.finish_reason != null) {
      if (!['stop', 'tool_calls', 'function_call'].includes(choice.finish_reason))
        throw Error('incomplete')
      ended = true
    }
  }
  if (!ended || (!content && !calls.size)) throw Error('incomplete')
  if (content) {
    const part = { type: 'output_text', text: content, annotations: [] }
    const item = {
      type: 'message',
      id: mid,
      role: 'assistant',
      status: 'completed',
      content: [part],
    }
    if (thinking) previous.set(digest(content), thinking)
    event('response.output_text.done', {
      output_index: 0,
      content_index: 0,
      item_id: mid,
      text: content,
    })
    event('response.content_part.done', { output_index: 0, content_index: 0, item_id: mid, part })
    event('response.output_item.done', { output_index: 0, item })
    output.push(item)
  }
  for (const call of calls.values()) {
    const tool = request.tools?.find(
      (t) =>
        t.name === call.name &&
        (t.type === 'function' || (t.type === 'custom' && t.name === 'apply_patch')),
    )
    if (
      !tool ||
      !validTool(call.name) ||
      typeof call.id !== 'string' ||
      !call.id ||
      call.id.length > 255
    )
      throw Error('invalid tool')
    const meta = {
      id: 'fc_' + randomUUID(),
      call_id: call.id,
      name: call.name,
      status: 'completed',
    }
    const item =
      tool.type === 'custom'
        ? { ...meta, type: 'custom_tool_call', input: JSON.parse(call.args).input }
        : { ...meta, type: 'function_call', arguments: call.args || '{}' }
    if (thinking) previous.set(call.id, thinking)
    event('response.output_item.added', { output_index: output.length, item })
    event('response.output_item.done', { output_index: output.length, item })
    output.push(item)
  }
  let size = 0,
    kept = 0
  for (const [key, value] of [...previous].reverse()) {
    size += value.length
    if (size > maxBytes || ++kept > 256) previous.delete(key)
  }
  event('response.completed', {
    response: { id, model: request.model, status: 'completed', output, usage },
  })
  res.end()
}

export async function startChatTransport({ provider, model, key }) {
  if (!presets(provider).some((m) => m.id === model))
    throw new PublicError('请从该服务的按量 API 列表选择模型。')
  const test = process.env.SPS_TEST_RESPONSES_URL
  if (
    test !== undefined
      ? !/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/v1)?$/.test(test) || key !== 'sps-local-fixture'
      : key === 'sps-local-fixture'
  )
    throw new PublicError('离线测试仅允许本机回环地址和专用假密钥。')
  const endpoint = new URL(metered[provider] + '/chat/completions')
  const url = test ? new URL(endpoint.pathname, new URL(test).origin) : endpoint
  const token = randomBytes(32).toString('hex')
  const previous = new Map()
  const all = new AbortController()
  // The loopback adapter's own 502 is not an upstream response.
  let failure
  const server = createServer(async (req, res) => {
    const fail = (status) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(
        JSON.stringify({
          error: { message: 'API request failed (' + status + ')', type: 'api_error' },
        }),
      )
    }
    if (
      req.method !== 'POST' ||
      req.url !== '/v1/responses' ||
      req.headers.origin ||
      req.headers.authorization !== 'Bearer ' + token ||
      req.headers.host !== '127.0.0.1:' + server.address()?.port
    )
      return fail(403)
    failure = undefined
    const cancel = new AbortController()
    res.once('close', () => cancel.abort())
    try {
      const request = await body(req)
      const data = toChat(request, model, previous)
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.any([cancel.signal, all.signal, AbortSignal.timeout(3_540_000)]),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(data),
      })
      if (!response.ok) {
        failure = response.status >= 400 ? response.status : 'response'
        await response.body?.cancel().catch(() => {})
        return fail(response.status >= 400 ? response.status : 502)
      }
      await streamReply(res, response, request, previous)
    } catch (error) {
      failure =
        error instanceof TypeError || error?.name === 'TimeoutError' ? 'connection' : 'response'
      fail(502)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/v1',
    token,
    get failure() {
      return failure
    },
    close() {
      if (all.signal.aborted) return
      all.abort()
      previous.clear()
      server.close()
      server.closeAllConnections()
    },
  }
}

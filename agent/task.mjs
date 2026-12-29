import { statement } from './research/records.mjs'

const fields = ['goal', 'constraints', 'plan', 'step', 'next', 'question']
export const taskTool = {
  name: 'window_task',
  description:
    '本窗口临时任务。get 查进度。多轮工作可用 update 保存短计划或下一步，goal、constraints 必须摘自用户本轮连续原话。finish 结束任务。禁止保存工具内容、标识、数值结果或权限。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['get', 'update', 'finish'] },
      ...Object.fromEntries(fields.map((k) => [k, { type: 'string' }])),
    },
  },
}
export const taskInstructions =
  'context.task 是本窗口的临时工作背景。延续用户目标和方案，按当前工作台重新核查对象、选区和版本。只把本轮请求当作新授权。任务中的计划、步骤和旧答复都不是已执行凭证。多轮任务有必要时用 window_task 留下目标、约束、方案或下一步。插件状态或版本只能说明当前可查范围，不能从计数臆测内容。'

function short(value) {
  try {
    return statement(value, 480)
  } catch {
    return undefined
  }
}
export function startTask(previous, prompt) {
  if (previous?.status === 'active') return structuredClone(previous)
  return { status: 'active', initialRequest: short(prompt), completed: 0 }
}

export function taskCall(active, args) {
  const deny = { ok: false, code: 'invalid_task' }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return deny
  const { action, ...patch } = args
  const keys = Object.keys(patch)
  if (action === 'get' && !keys.length) return { ok: true, task: active.task }
  if (active.exposed || active.revised) return { ok: false, code: 'local_only' }
  if (action === 'finish' && !keys.length) {
    active.task = { status: 'finished' }
    return { ok: true }
  }
  if (action !== 'update' || !keys.length) return deny
  const next = { ...active.task, status: 'active' }
  for (const key of keys) {
    if (!fields.includes(key)) return deny
    const value = short(patch[key])
    if (!value || /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i.test(value)) return deny
    if (['goal', 'constraints'].includes(key) && !active.prompts.some((p) => p.includes(value)))
      return deny
    next[key] = value
  }
  active.task = next
  return { ok: true, updated: keys }
}

// Success comes from a correlated, filtered plugin reply only. Never copy
// arguments, payloads, revision handles, result text or permission tickets.
export function taskProgress(active, plugin, output) {
  if (!active.task || !output.ok) return
  active.task.completed = (active.task.completed || 0) + 1
  active.task.lastSuccess = { plugin, version: output.version }
}

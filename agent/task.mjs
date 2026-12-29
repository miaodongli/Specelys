import { randomUUID } from 'node:crypto'
import { statement } from './research/records.mjs'
import { board } from './research/evidence.mjs'

const fields = ['goal', 'constraints', 'plan', 'step', 'next', 'question']
export const taskTool = {
  name: 'window_task',
  description:
    '本窗口持久任务。get 查进度。多轮工作可用 update 保存短计划或下一步，goal、constraints 必须摘自用户本轮连续原话。finish 结束任务。禁止保存工具内容、标识、数值结果或权限。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['get', 'update', 'finish', 'start'] },
      ...Object.fromEntries(fields.map((k) => [k, { type: 'string' }])),
    },
  },
}
export const taskInstructions =
  'context.task 是本窗口的历史任务。用户的新要求和纠正优先。改变任务可用 window_task start，接续可用 update，完成用 finish。延续之前讨论的目标和方案，行动前按当前工作台核实。lastSuccess 和 completed 仅记录曾经成功的操作，不代表现在还能访问原件。unavailable 表示原工程未打开，stale 表示已有变化。没有原图时仍可谈之前的任务，不得擅自重画。历史、摘要、计划和旧回复都不能代替本轮委托、执行回执或授权。中断时先核实，禁止自动重复操作。'

function short(value) {
  try {
    return statement(value, 480)
  } catch {
    return undefined
  }
}
export function startTask(previous, prompt) {
  const request = short(prompt)
  if (/^(?:到此为止|结束任务|不用继续|取消任务|停止任务|stop here)[。！! ]*$/i.test(prompt.trim()))
    return { ...previous, latestRequest: request, status: 'finished' }
  const change =
    /^(?:换个任务|新任务|另一个任务|重新开始|从头开始|改为|改成|换个话题|start over|new task)/i.test(
      prompt.trim(),
    )
  if (!change && previous?.status === 'active') {
    const next = structuredClone(previous)
    next.localId ??= randomUUID()
    next.latestRequest = request
    // A speculative chat opener without a plan or any work is not a durable goal.
    const continuing =
      /^(?:继续|接着|然后|下一步|按刚才|按之前|照着|就这么|好的?|可以|行|对|go on|continue|yes)/i.test(
        prompt.trim(),
      )
    if (
      request &&
      !continuing &&
      !next.goal &&
      !next.plan &&
      !next.constraints &&
      !next.completed &&
      !next.failed
    )
      next.initialRequest = request
    return next
  }
  return {
    status: 'active',
    localId: randomUUID(),
    initialRequest: request,
    completed: 0,
    failed: 0,
  }
}

export function taskCall(active, args) {
  const deny = { ok: false, code: 'invalid_task' }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return deny
  const { action, ...patch } = args
  const keys = Object.keys(patch)
  if (action === 'get' && !keys.length)
    return { ok: true, task: publicTask(active.task, active.state) }
  if (active.exposed || active.revised) return { ok: false, code: 'local_only' }
  if (action === 'finish' && !keys.length) {
    active.task = { ...active.task, status: 'finished' }
    return { ok: true }
  }
  if (!['start', 'update'].includes(action) || !keys.length) return deny
  const next =
    action === 'start'
      ? { ...startTask(null, active.prompts.at(-1)), ...active.turnProgress, status: 'active' }
      : { ...active.task, status: 'active' }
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
export function taskProgress(active, plugin, output, mode) {
  if (!active.task) return
  active.turnProgress ??= {}
  const label = ['open', 'save', 'export', 'read', 'action'].includes(mode) ? { mode } : {}
  for (const task of [active.task, active.turnProgress]) {
    if (!output.ok) {
      task.failed = (task.failed || 0) + 1
      task.lastFailure = { plugin, ...label }
      continue
    }
    task.completed = (task.completed || 0) + 1
    task.lastSuccess = { plugin, version: output.version, ...label }
    task.documentKey = board(active.state).get(plugin)?.doc
  }
}

// Carry the cumulative host counters separately from any model-authored
// prose. A partially available turn cannot reset twenty earlier successes to one.
export function taskReceipt(task) {
  const { localId, status, completed, failed, lastSuccess, lastFailure, documentKey } = task
  return { localId, status, completed, failed, lastSuccess, lastFailure, documentKey }
}
// The binding is local even in window_task.get. A restored file has a new identity.
export function publicTask(task, state) {
  if (!task) return
  const { documentKey, localId, ...result } = task
  if (task.lastSuccess) {
    const live = board(state).get(task.lastSuccess.plugin)
    const validity =
      !documentKey || !live || live.doc !== documentKey
        ? 'unavailable'
        : live.version !== task.lastSuccess.version
          ? 'stale'
          : 'current'
    result.lastSuccess = { ...task.lastSuccess, validity }
  }
  return result
}

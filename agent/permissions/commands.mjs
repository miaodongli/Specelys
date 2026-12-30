import { commandDialect } from '../platform/index.mjs'

// Desktop hosts negotiate an explicit tool-only Core thread. Only this adapter
// connects a model request to the leased projection. No project/path parameters.
export const commandTools = commandDialect
  ? [
      {
        name: 'workspace_command',
        description:
          '在当前会话的隔离工作副本执行一条 ' +
          commandDialect +
          ' 命令。仅用相对路径，不能联网。项目原件不在此处。工作副本的变更另行核验后才能写回项目。',
        parameters: {
          type: 'object',
          properties: { cmd: { type: 'string', maxLength: 8192 } },
          required: ['cmd'],
          additionalProperties: false,
        },
      },
    ]
  : []
export async function command(context, active, args) {
  const cmd = args?.cmd
  if (
    !commandDialect ||
    !context.host ||
    typeof cmd !== 'string' ||
    !cmd.trim() ||
    cmd.length > 8192 ||
    cmd.includes('\0') ||
    Object.keys(args).length !== 1
  )
    return { ok: false, code: 'invalid_command' }
  active.dispatch?.auth.check()
  const result = await context.host({ action: 'workspace_command', cmd })
  active.dispatch?.auth.check()
  return { ok: result.status === 0, code: result.status === 0 ? 'ok' : 'command_failed', ...result }
}

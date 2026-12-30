// The provider process is trusted SPS code. It cannot dispatch commands or
// inspect a project directly: thread/start must acknowledge isolated tools
// before the first user input. A separate OS sandbox handles workspace commands.
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { windows, native } from './native.mjs'
import { privateHome } from './vault.mjs'
// The protocol adapter owns all Core flags. Expose only the capabilities
// and paths available to this process.
export const separateTools = true
export const appContainer = windows
export const catalogPath = (path) => path
export const stopped = 'SPS 内置 Agent 已退出，请检查本机平台组件和运行权限。'

export function spawnIsolated({ root, roles, account, command, variables, diagnostics }) {
  const base = realpathSync(process.env.SPS_TRANSFER || tmpdir())
  const container = mkdtempSync(join(base, 'agent-'))
  const tmp = join(container, 'tmp')
  mkdirSync(tmp, { mode: 0o700 })
  const empty = join(container, 'empty')
  mkdirSync(empty, { mode: 0o700 })
  const home = account ? privateHome() : join(container, 'account')
  if (!account) mkdirSync(home, { mode: 0o700 })
  const env = {
    ...variables,
    CODEX_HOME: home,
    HOME: container,
    LANG: 'en_US.UTF-8',
    TMPDIR: tmp,
    PATH: '/usr/bin:/bin',
    SHELL: '/bin/sh',
  }
  if (windows) {
    const system = native.systemDirectory()
    Object.assign(env, {
      USERPROFILE: container,
      APPDATA: container,
      LOCALAPPDATA: container,
      TEMP: tmp,
      TMP: tmp,
      SystemRoot: dirname(system),
      WINDIR: dirname(system),
      PATH: system,
      ComSpec: join(system, 'cmd.exe'),
    })
  }
  const child = spawn(join(root, roles.entrypoint), command, {
    cwd: empty,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', diagnostics ? 'inherit' : 'ignore'],
  })
  child.spsCwd = empty
  child.once('close', () => {
    try {
      if (dirname(container) === base && realpathSync(container) === container)
        rmSync(container, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      /* The enclosing private lease is reclaimed by Rust. */
    }
  })
  return child
}
export function guardBridge(shutdown) {
  if (!windows) process.umask(0o077)
  process.once('SIGTERM', shutdown)
  process.stdout.once('error', shutdown)
}
export function terminate(child) {
  child.stdin.end()
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
}

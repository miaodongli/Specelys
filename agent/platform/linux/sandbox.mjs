// Native capsule for an already verified package. Its caller provides a
// command, a projected workspace and optional private storage, never a
// project path. Only the outer provider transport has network access.
import { spawn } from 'node:child_process'
import { join, dirname } from 'node:path'
import { privateHome } from '../vault.mjs'
export const separateTools = false
export const appContainer = false
export const catalogPath = () => '/opt/models.json'
export const stopped = 'SPS 内置 Agent 已退出，请检查 Linux 用户命名空间和 bubblewrap。'
export function spawnIsolated({
  root,
  roles,
  catalog,
  workFd,
  account,
  command,
  variables,
  diagnostics,
}) {
  const env = {
    HOME: '/home/sps',
    ...variables,
    PATH: '/opt/helpers:/opt/runtime/' + dirname(roles.search) + ':/usr/bin:/bin',
    LANG: 'C.UTF-8',
    SHELL: '/bin/bash',
    USER: 'sps',
    LOGNAME: 'sps',
    // The transport and its state live on private tmpfs. Core must dispatch
    // its Linux helper from the installed executable, not a session alias in
    // /private/tmp/arg0-linux which the inner read policy deliberately masks.
    TMPDIR: '/private',
    CODEX_HOME: '/private/account',
  }
  // Mount only the isolated working copy at /work. Never accept the original project descriptor.
  // Core runs its own restricted command sandbox inside this separate mount/PID namespace.
  const args = [
    '--unshare-all',
    '--share-net',
    '--die-with-parent',
    '--new-session',
    '--ro-bind',
    root,
    '/opt/runtime',
    // On Linux without the pinned-fd optimization the nested launcher
    // resolves argv[0] through PATH. All helper aliases name the same
    // digest-verified App Server and cannot be replaced from /work.
    ...['codex-linux-sandbox', 'apply_patch', 'applypatch'].flatMap((name) => [
      '--symlink',
      '/opt/runtime/' + roles.entrypoint,
      '/opt/helpers/' + name,
    ]),
    '--ro-bind',
    catalog,
    '/opt/models.json',
    '--ro-bind',
    '/usr/bin',
    '/usr/bin',
    '--ro-bind',
    '/usr/lib',
    '/usr/lib',
    '--symlink',
    'usr/bin',
    '/bin',
    '--symlink',
    'usr/lib',
    '/lib',
    '--symlink',
    'usr/lib64',
    '/lib64',
    '--ro-bind-try',
    '/usr/lib64',
    '/usr/lib64',
    ...[
      '/etc/resolv.conf',
      '/etc/hosts',
      '/etc/ssl/certs/ca-certificates.crt',
      '/etc/nsswitch.conf',
      '/etc/ld.so.cache',
      '/etc/os-release',
    ].flatMap((f) => ['--ro-bind-try', f, f]),
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    // fd 3 points to the per-session temporary tree, including for project chats.
    ...(workFd == null ? ['--tmpfs', '/work'] : ['--bind-fd', '3', '/work']),
    '--tmpfs',
    '/home/sps',
    '--tmpfs',
    '/private',
    ...(account ? ['--bind', privateHome(), '/private/account'] : ['--dir', '/private/account']),
    '--chdir',
    '/work',

    '/opt/runtime/' + roles.entrypoint,
    ...command,
  ]
  return spawn(join(root, roles.sandbox), args, {
    env,
    stdio: [
      'pipe',
      'pipe',
      diagnostics ? 'inherit' : 'ignore',
      ...(workFd == null ? [] : [workFd]),
    ],
  })
}

export function guardBridge(shutdown) {
  process.umask(0o077)
  process.once('SIGTERM', shutdown)
  process.stdout.once('error', shutdown)
}
export function terminate(child) {
  child.stdin.end()
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
}

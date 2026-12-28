// Developer-only tools. No command here is used by the installed launcher.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, constants, openSync, realpathSync } from 'node:fs'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'

const platform = fileURLToPath(new URL('.', import.meta.url))
const system = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }

export function buildServer(root, binary) {
  execFileSync(
    'cargo',
    ['build', '--manifest-path', 'backend/Cargo.toml', '--release', '--locked'],
    { cwd: root, stdio: 'inherit' },
  )
  execFileSync('/usr/bin/install', ['-m755', 'backend/target/release/' + binary, 'bin/' + binary], {
    cwd: root,
    stdio: 'inherit',
  })
}

// A process exit also releases the inherited open-file lock. No stale PID file.
export function lockMaintenance(dir) {
  const fd = openSync(dir, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW)
  const r = spawnSync('/usr/bin/flock', ['-n', '3'], {
    env: system,
    stdio: ['ignore', 'ignore', 'ignore', fd],
  })
  if (r.status !== 0) {
    closeSync(fd)
    throw Error('另一项运行时维护正在进行，或无法锁定开发目录。')
  }
  return () => closeSync(fd)
}
export function exchange(a, b) {
  execFileSync('/usr/bin/python3', ['-I', join(platform, 'exchange.py'), a, b], {
    env: system,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

// A generator is not the production runtime. It sees neither the working
// checkout, user files, their credentials, network, nor any installed CLI.
const capsule = [
  '--unshare-all',
  '--die-with-parent',
  '--new-session',
  '--clearenv',
  '--setenv',
  'HOME',
  '/tmp',
  '--setenv',
  'CODEX_HOME',
  '/tmp',
  '--setenv',
  'PATH',
  '/usr/bin:/bin',
  '--setenv',
  'LANG',
  'C.UTF-8',
  '--ro-bind',
  '/usr/bin',
  '/usr/bin',
  '--ro-bind',
  '/usr/lib',
  '/usr/lib',
  '--ro-bind',
  '/usr/lib64',
  '/usr/lib64',
  '--symlink',
  'usr/bin',
  '/bin',
  '--symlink',
  'usr/lib',
  '/lib',
  '--symlink',
  'usr/lib64',
  '/lib64',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--tmpfs',
  '/tmp',
  '--chdir',
  '/tmp',
]
const run = (args) =>
  execFileSync('/usr/bin/bwrap', [...capsule, ...args], {
    encoding: 'utf8',
    env: system,
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

export function describeProgram(path, args = ['--version']) {
  return run(['--ro-bind', path, '/program', '/program', ...args]).trim()
}
export async function generateSchemas(generator, dir) {
  for (const kind of ['stable', 'full']) {
    const out = join(dir, kind)
    await mkdir(out, { recursive: true })
    run([
      '--ro-bind',
      generator,
      '/generator',
      '--bind',
      out,
      '/out',
      '/generator',
      'app-server',
      'generate-json-schema',
      '--out',
      '/out',
      ...(kind === 'full' ? ['--experimental'] : []),
    ])
  }
}
export async function extract(archive, dir) {
  await mkdir(dir)
  const child = spawn(
    '/usr/bin/bwrap',
    [
      ...capsule,
      '--bind',
      dir,
      '/out',
      '/usr/bin/tar',
      '-xf',
      '-',
      '--no-same-owner',
      '--no-same-permissions',
      '-C',
      '/out',
    ],
    { env: system, stdio: ['pipe', 'ignore', 'ignore'] },
  )
  try {
    const [[code]] = await Promise.all([
      once(child, 'close'),
      pipeline(createReadStream(archive), createZstdDecompress(), child.stdin),
    ])
    if (code !== 0) throw Error('解包失败')
  } catch (err) {
    child.kill()
    throw Error('官方运行时解包失败，请检查归档和本机隔离能力。', { cause: err })
  }
}

// Tests get a fresh filesystem view with no user or network access. Both
// named executables are absolute. Only loopback is enabled for SSE fixtures.
export function runProbe(root, command) {
  const commandLine = [
    '/usr/bin/unshare',
    '-Urn',
    '/bin/bash',
    '-ceu',
    '/usr/sbin/ip link set lo up; exec "$@"',
    'fixture',
    '/usr/bin/bwrap',
    ...capsule,
    '--share-net',
    '--ro-bind',
    realpathSync(process.execPath),
    '/opt/node/node',
    '--ro-bind',
    root,
    '/opt/sps',
    '--setenv',
    'PATH',
    '/opt/node:/usr/bin:/bin',
    '--setenv',
    'SPS_CORE_PROBE',
    'isolated',
    '--setenv',
    'SPS_CLI',
    '/opt/sps/bin/sps.mjs',
    '--chdir',
    '/opt/sps',
    '/opt/node/node',
    ...command,
  ]
  return execFileSync(commandLine[0], commandLine.slice(1), {
    env: system,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

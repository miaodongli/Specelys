import { copyFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { app } from '../agent/platform/distribution.mjs'
import { host } from '../agent/platform/target.mjs'
import { buildServer } from './platform/index.mjs'

if (host.native) {
  execFileSync(
    'cargo',
    ['build', '--manifest-path', 'backend/Cargo.toml', '--release', '--locked'],
    { cwd: app, stdio: 'inherit' },
  )
  mkdirSync(join(app, 'bin'), { recursive: true })
  const output = join(app, 'backend/target/release')
  copyFileSync(join(output, host.backend), join(app, 'bin', host.backend))
  copyFileSync(
    join(output, host.os === 'win32' ? 'sps_native.dll' : 'libsps_native.dylib'),
    join(app, 'bin/sps-native.node'),
  )
} else buildServer(app, host.backend)

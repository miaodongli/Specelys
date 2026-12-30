// Include the license texts from the locked crates actually selected for
// this build, including their transitive build dependencies.
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { app } from '../agent/platform/distribution.mjs'
export function rustNotices() {
  const triple = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (.+)$/m)?.[1]
  if (!triple) throw Error('无法确认 Rust 编译目标')
  const metadata = JSON.parse(
    execFileSync(
      'cargo',
      [
        'metadata',
        '--locked',
        '--offline',
        '--format-version',
        '1',
        '--manifest-path',
        'backend/Cargo.toml',
        '--filter-platform',
        triple,
      ],
      { cwd: app, maxBuffer: 16 << 20 },
    ),
  )
  const texts = new Map()
  for (const pkg of metadata.packages) {
    if (pkg.id === metadata.resolve.root) continue
    const folder = dirname(pkg.manifest_path)
    const paths = readdirSync(folder, { withFileTypes: true })
      .filter(
        (e) => e.isFile() && /^(?:licen[cs]e|copying|notice|copyright)(?:[.-]|$)/i.test(e.name),
      )
      .map((e) => join(folder, e.name))
      .sort()
    if (
      !paths.length &&
      /^napi(?:-build|-derive|-derive-backend|-sys)?$/.test(pkg.name) &&
      pkg.license === 'MIT' &&
      pkg.repository?.startsWith('https://github.com/napi-rs/napi-rs')
    )
      paths.push(join(app, 'licenses/napi-rs-MIT.txt'))
    if (!paths.length) throw Error('缺少许可 ' + pkg.name + ' ' + pkg.version)
    for (const path of paths) {
      const body = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trim()
      if (!body || body.includes('\uFFFD')) throw Error('无法读取许可 ' + pkg.name)
      const uses = texts.get(body) ?? []
      uses.push(pkg.name + ' ' + pkg.version + ' (' + pkg.license + ')')
      texts.set(body, uses)
    }
  }
  return [...texts]
    .map(([body, names]) => names.sort().join('\n') + '\n\n' + body + '\n')
    .join('\n---\n\n')
}

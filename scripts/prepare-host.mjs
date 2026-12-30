// Developer/CI only. No installer scripts or runtime downloads in npm packages.
import { host } from '../agent/platform/target.mjs'
import { verifyTree, verifyRuntime, hashFile } from '../agent/platform/package.mjs'
import { lock, vendor, app } from '../agent/platform/distribution.mjs'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'

const [mode, supplied] = process.argv.slice(2)
if (!['restore', 'integrity'].includes(mode)) throw Error('需要 restore 或 integrity')
if (!host.native) {
  // Preserve the existing Linux maintenance lock, rollback and probe machinery.
  await import('./runtime.mjs')
} else {
  if (hashFile(join(vendor, 'app-server-contract.json')) !== lock.compatibility.contractSha256)
    throw Error('Core 接口基线错误')
  verifyTree(
    join(vendor, 'licenses'),
    Object.fromEntries(Object.entries(lock.licenses).map(([name, v]) => [name, v.sha256])),
  )
  const root = join(vendor, host.runtime)
  if (mode === 'restore' && !existsSync(root)) {
    const staging = mkdtempSync(join(app, 'scripts/.codex-stage-'))
    try {
      const source = lock.archive
      const url =
        'https://github.com/openai/codex/releases/download/rust-v' +
        lock.version +
        '/codex-app-server-package-' +
        host.target +
        '.tar.zst'
      if (source.url !== url || source.bytes > 512 * 1024 * 1024) throw Error('来源不符')
      const file = supplied ? resolve(supplied) : join(staging, 'core.tar.zst')
      if (!supplied)
        execFileSync(
          'curl',
          [
            '-q',
            '-fsSL',
            '--proto',
            '=https',
            '--proto-redir',
            '=https',
            '--retry',
            '3',
            '--max-time',
            '300',
            '--max-filesize',
            String(source.bytes),
            '-o',
            file,
            url,
          ],
          { stdio: 'inherit' },
        )
      const archive = readFileSync(file)
      if (archive.length !== source.bytes || digest(archive) !== source.sha256)
        throw Error('归档完整性错误')
      const dir = join(staging, 'codex')
      unpack(archive, dir)
      verifyRuntime(dir, lock)
      renameSync(dir, root)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }
  verifyRuntime(root, lock)
  console.log('Core verified', host.id, lock.version, lock.commit)
}
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

// The pinned upstream tar uses short file names and regular files only.
// Extract only after validating the complete archive and each allowlisted body.
function unpack(archive, dir) {
  const tar = zstdDecompressSync(archive, { maxOutputLength: 850 * 1024 * 1024 })
  let offset = 0
  while (offset + 512 <= tar.length) {
    const h = tar.subarray(offset, offset + 512)
    if (!h[0]) break
    const field = (start, n) => h.toString('ascii', start, start + n).split('\0')[0]
    const name = field(0, 100)
    const size = Number.parseInt(field(124, 12), 8)
    if (!Number.isSafeInteger(size) || size < 0) throw Error('tar 大小错误')
    const start = offset + 512
    offset = start + Math.ceil(size / 512) * 512
    if ((h[156] === 53 && size === 0) || h[156] === 120) continue
    const bytes = tar.subarray(start, start + size)
    if (
      ![48, 0].includes(h[156]) ||
      !Object.hasOwn(lock.files, name) ||
      !name.split('/').every((n) => /^[a-z0-9][a-z0-9._-]*$/i.test(n)) ||
      bytes.length !== size ||
      digest(bytes) !== lock.files[name]
    )
      throw Error('未登记的 Core 文件')
    const dest = join(dir, name)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, bytes, { flag: 'wx', mode: name === lock.roles.metadata ? 0o644 : 0o755 })
  }
}

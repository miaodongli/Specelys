// 仅供开发者显式准备或离线核验。SPS 安装和启动都不运行本脚本。
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import zlib from 'node:zlib'

const scripts = import.meta.dirname
const vendor = resolve(scripts, '../vendor')
const runtime = join(vendor, 'codex')
const manifest = join(vendor, 'runtime-lock.json')

async function digest(file) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return hash.digest('hex')
}

// 与清单逐层比对，禁止符号链接和额外文件混入 npm 包。
async function checkTree(root, expected, prefix = '') {
  const dir = resolve(root, prefix)
  if (!(await lstat(dir)).isDirectory()) throw Error('目录无效或为链接 ' + dir)
  const names = new Set(Object.keys(expected)
    .filter((file) => file.startsWith(prefix))
    .map((file) => file.slice(prefix.length).split('/')[0]))
  for (const name of await readdir(dir)) {
    const relative = prefix + name
    if (!names.delete(name)) throw Error('未登记文件 ' + relative)
    if (!Object.hasOwn(expected, relative)) {
      await checkTree(root, expected, relative + '/')
      continue
    }
    const path = join(root, relative)
    const stat = await lstat(path)
    if (!stat.isFile() || (stat.mode & 0o6000)) throw Error('文件类型或权限无效 ' + relative)
    if (expected[relative] !== await digest(path)) throw Error('SHA-256 不匹配 ' + relative)
    if (/^(bin|codex-path|codex-resources)\//.test(relative) && !(stat.mode & 0o100)) {
      throw Error('缺少执行权限 ' + relative)
    }
  }
  if (names.size) throw Error('缺少文件 ' + prefix + [...names].join(', '))
}

async function verify(root, lock) {
  await checkTree(root, lock.files)
  const meta = JSON.parse(await readFile(join(root, 'codex-package.json'), 'utf8'))
  if (meta.layoutVersion !== 1 || meta.entrypoint !== 'bin/codex-app-server' ||
      meta.version !== lock.version || meta.target !== lock.target || meta.variant !== lock.variant) {
    throw Error('Codex 版本、入口或平台与锁定清单不符')
  }
}

async function checkArchive(path, archive) {
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size !== archive.bytes || await digest(path) !== archive.sha256) {
    throw Error('官方归档文件大小或 SHA-256 不匹配')
  }
}

async function prepare(lock, input) {
  const installed = await lstat(runtime).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (installed) {
    if (input) await checkArchive(input, lock.archive)
    return // 由主流程检查现有文件，损坏时不覆盖、不回退。
  }
  if (!zlib.createZstdDecompress) throw Error('准备归档需要支持 Zstd 的 Node.js，建议使用 Node.js 24')
  const stage = await mkdtemp(join(scripts, '.codex-stage-'))
  try {
    const archive = join(stage, 'runtime.tar.zst')
    if (input) {
      await copyFile(input, archive)
    } else {
      execFileSync('curl', ['-q', '--proto', '=https', '--proto-redir', '=https', '-fsSL',
        '--max-time', '300', '--retry', '2', '-o', archive, lock.archive.url], { stdio: 'inherit' })
    }
    // 只有经固定摘要校验通过的官方包才进入 tar。
    await checkArchive(archive, lock.archive)
    const extracted = join(stage, 'codex')
    await mkdir(extracted)
    const tar = spawn('tar', ['-xf', '-', '--no-same-owner', '--no-same-permissions', '-C', extracted],
      { stdio: ['pipe', 'ignore', 'inherit'], env: { PATH: '/usr/bin:/bin' } })
    const [[code]] = await Promise.all([
      once(tar, 'close'),
      pipeline(createReadStream(archive), zlib.createZstdDecompress(), tar.stdin),
    ])
    if (code !== 0) throw Error('归档解包失败')
    await verify(extracted, lock)
    await rename(extracted, runtime)
  } finally {
    if (dirname(stage) === scripts && stage.startsWith(join(scripts, '.codex-stage-')) &&
        await realpath(stage) === stage) await rm(stage, { recursive: true })
  }
}

async function main([action, input, ...extra]) {
  if (extra.length || !['prepare', 'verify'].includes(action) || (input && action !== 'prepare')) {
    throw Error('使用 npm run prepare:runtime [-- 本地归档路径] 或 npm run verify:runtime')
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('当前运行时仅支持 Linux x64')
  if (!(await lstat(vendor)).isDirectory() || !(await lstat(manifest)).isFile()) {
    throw Error('vendor 目录或版本清单无效')
  }
  const lock = JSON.parse(await readFile(manifest, 'utf8'))
  const extraFiles = (await readdir(vendor)).filter((n) => !['codex', 'licenses', 'runtime-lock.json'].includes(n))
  if (extraFiles.length) throw Error('vendor 下出现未登记文件 ' + extraFiles.join(', '))
  const licenses = Object.fromEntries(Object.entries(lock.licenses).map(([name, spec]) => [name, spec.sha256]))
  await checkTree(join(vendor, 'licenses'), licenses)
  if (action === 'prepare') await prepare(lock, input)
  await verify(runtime, lock)
  console.log('已核验 Codex App Server ' + lock.version + ' · ' + lock.target + ' · 程序、资源与许可完整')
}

main(process.argv.slice(2)).catch((error) => {
  console.error('运行时检查失败。' + error.message)
  process.exitCode = 1
})

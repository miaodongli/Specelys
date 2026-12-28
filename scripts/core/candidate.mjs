import { createReadStream, createWriteStream, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { host, extract, generateSchemas, describeProgram } from '../platform/index.mjs'
import { hashFile, verifyRuntime } from '../../agent/platform/package.mjs'
import {
  assetNames,
  contractName,
  lockName,
  state,
  realDirectory,
  verifyVendor,
  contract,
  writeJson,
} from './package.mjs'
import { resolveRelease, acquire, collectLicenses } from './upstream.mjs'
import { compareContract, projectContract, readSchemas } from './protocol.mjs'
import { captureModels } from './verify.mjs'

export function inspectCapabilities(dir, lock) {
  const path = join(dir, host.runtime, lock.roles.entrypoint)
  const version = describeProgram(path)
  const help = describeProgram(path, ['--help'])
  if (version !== lock.variant + ' ' + lock.version) throw Error('归档内程序版本不匹配')
  for (const option of ['--strict-config', '--listen', '--config'])
    if (!help.includes(option)) throw Error('缺少必要启动选项 ' + option)
  return {
    strictConfig: true,
    listen: true,
    loginConstraint: help.includes('--forced-login-method') ? 'flag' : 'config',
  }
}
export async function prepareCandidate(version, { save, local }, report) {
  const base = verifyVendor()
  const release = resolveRelease(version)
  report.target = version
  report.commit = release.commit
  report.archive = release.archive
  const cache = join(state, 'downloads')
  const assets = {}
  for (const [key, name] of Object.entries(assetNames)) {
    assets[key] = acquire(release[key], cache, local ? join(local, name) : undefined)
  }
  const slot = mkdtempSync(join(state, 'stage-'))
  const dir = join(slot, 'vendor')
  let kept = false
  try {
    mkdirSync(dir)
    const runtime = join(dir, host.runtime)
    await extract(assets.archive, runtime)
    // Allow only the audited layout. New helpers and dependencies require review.
    const files = Object.fromEntries(
      Object.values(base.roles).map((name) => [name, hashFile(join(runtime, name))]),
    )
    const lock = {
      format: base.format,
      platform: host.id,
      roles: base.roles,
      version,
      commit: release.commit,
      target: host.target,
      variant: host.variant,
      archive: release.archive,
      files,
    }
    report.flags = inspectCapabilities(dir, lock)
    lock.compatibility = { loginConstraint: report.flags.loginConstraint }
    verifyRuntime(runtime, lock)
    lock.licenses = collectLicenses(dir, lock, base)
    report.licenseChanges = Object.keys(lock.licenses).filter(
      (name) => lock.licenses[name].sha256 !== base.licenses[name]?.sha256,
    )
    const generator = join(slot, 'generator')
    await pipeline(
      createReadStream(assets.generator),
      createZstdDecompress(),
      createWriteStream(generator, { flags: 'wx', mode: 0o700 }),
    )
    const schemas = join(slot, 'schemas')
    await generateSchemas(generator, schemas)
    const snapshot = projectContract(await readSchemas(schemas, assets.config))
    report.diff = compareContract(contract(), snapshot)
    writeJson(join(dir, contractName), snapshot)
    lock.compatibility = {
      ...lock.compatibility,
      generator: release.generator,
      config: release.config,
      contractSha256: hashFile(join(dir, contractName)),
    }
    if (!report.diff.ok) throw Error('上游协议变化需要处理，已拒绝候选。')
    if (report.licenseChanges.length) throw Error('许可发生变化，需人工核对并调整许可策略。')
    lock.offlineModels = captureInitialCatalog(dir, lock, base.offlineModels)
    writeJson(join(dir, lockName), lock)
    verifyVendor(dir)
    if (
      base.version === version &&
      (base.commit !== lock.commit ||
        base.archive.sha256 !== lock.archive.sha256 ||
        base.compatibility.generator.sha256 !== lock.compatibility.generator.sha256 ||
        base.compatibility.config.sha256 !== lock.compatibility.config.sha256 ||
        base.compatibility.contractSha256 !== lock.compatibility.contractSha256)
    ) {
      throw Error('同版本的官方资产、提交或协议与已锁定内容不同，拒绝覆盖。')
    }
    report.offlineModels = lock.offlineModels.length
    report.modelListChanged =
      JSON.stringify(base.offlineModels) !== JSON.stringify(lock.offlineModels)
    if (save) {
      rmSync(generator)
      rmSync(realDirectory(schemas), { recursive: true })
      kept = true
      return slot
    }
  } finally {
    if (!kept && dirname(realDirectory(slot)) === state) rmSync(slot, { recursive: true })
  }
}
function captureInitialCatalog(dir, lock, offlineModels) {
  // Only bootstrap the adapter to run the native, logged-out model/list.
  // No UI, accounts or cached model lists are available inside this probe.
  writeJson(join(dir, lockName), { ...lock, offlineModels })
  return captureModels(dir)
}

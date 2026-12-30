import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { sandbox, makePackage } from './isolation-fixture.mjs'
const leftovers = (base) =>
  readdirSync(base).filter((n) => /^\.(install-|remove-|stage-|pending-)/.test(n))

test('外部目录下载校验、并发安装、停用和卸载均核对安装标识', async (t) => {
  const { id, home, plugin, state, post, manage, run, headers, url } = await sandbox(t, {
    absent: true,
  })
  const meta = await state()
  assert(meta.available && !meta.installed && !meta.enabled)
  assert(!existsSync(dirname(plugin)))
  for (const data of [
    { id: '../shapes', action: 'install' },
    { id, action: 'install', path: '/tmp' },
    { id: 'missing', action: 'install' },
  ])
    assert((await post('/api/plugins', data)).status >= 400)
  assert(!existsSync(dirname(plugin)))
  const res = await post('/api/plugins/download', { id })
  assert.equal(res.status, 200)
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await res.arrayBuffer()))
      .digest('hex'),
    meta.sha256,
  )
  assert.equal((await state()).installed, false)
  const installs = await Promise.all([manage('install', meta), manage('install', meta)])
  assert.deepEqual(installs.map((r) => r.status).sort(), [200, 409])
  const first = await state()
  assert(first.enabled)
  assert((await fetch(url + '/api/plugins/' + id + '/' + first.generation, { headers })).ok)
  const userFile = join(home, '.specelys', 'user-files-preserved')
  writeFileSync(userFile, 'keep')
  assert.equal((await manage('disable')).status, 200)
  assert(!(await state()).enabled)
  assert(existsSync(join(plugin, 'run')))
  assert.equal((await run({ generation: first.generation })).status, 409)
  assert.equal((await manage('enable')).status, 200)
  assert((await state()).enabled)
  assert.equal((await manage('uninstall', first)).status, 409)
  assert.equal((await manage('uninstall')).status, 200)
  assert(!(await state()).installed)
  assert(!existsSync(plugin))
  assert.equal(readFileSync(userFile, 'utf8'), 'keep')
  assert.deepEqual(leftovers(dirname(plugin)), [])
})
test('无法卸载同名的非受管目录或软链接', async (t) => {
  for (const linked of [false, true]) {
    const { plugin, home, manage } = await sandbox(t, { absent: true })
    const dir = linked ? join(home, 'private') : plugin
    mkdirSync(dir, { recursive: true })
    if (linked) {
      mkdirSync(dirname(plugin), { recursive: true })
      symlinkSync(dir, plugin)
      writeFileSync(
        join(dir, '.sps-installed.json'),
        '{"id":"shapes","version":"1.0.0","enabled":true}',
      )
    }
    const note = join(dir, 'preserve')
    writeFileSync(note, 'unchanged')
    for (const op of ['uninstall', 'install', 'enable', 'disable'])
      assert.equal((await manage(op)).status, 409)
    assert.equal(readFileSync(note, 'utf8'), 'unchanged')
  }
})
test('拒收损坏、缺少界面或操作、不兼容、链接和截断的包', async (t) => {
  const { plugin, home, first, manage, offline } = await sandbox(t, { absent: true })
  writeFileSync(first.archive, Buffer.alloc(first.bytes.length))
  assert.equal((await manage('install')).status, 422)
  for (const custom of [
    { noGui: true },
    { noWorker: true },
    { manifest: { permissions: ['network'] } },
    { manifest: { operations: [] } },
    { manifest: { protocol: { min: 2, max: 3 } } },
    {
      extra: (dir) => {
        symlinkSync('/tmp', join(dir, 'link'))
        return ['link']
      },
    },
  ]) {
    const file = makePackage(home, '1.0.0', custom)
    assert.equal((await offline(file.bytes)).status, 422)
  }
  assert.equal((await offline(first.bytes.subarray(0, -6))).status, 422)
  assert.equal((await offline(Buffer.concat([first.bytes, Buffer.from('bad')]))).status, 422)
  assert(!existsSync(plugin))
  assert.deepEqual(leftovers(dirname(plugin)), [])
  assert.equal((await offline(first.bytes)).status, 200)
  assert.equal((await offline(first.bytes)).status, 409)
})
test('新版只提示，损坏的更新保留旧版，主动升级保持停用状态且旧调用失效', async (t) => {
  const { home, manage, state, plugin, run, halt, start } = await sandbox(t)
  const original = await state()
  const newer = makePackage(home, '1.1.0')
  newer.publish()
  await halt()
  await start()
  const candidate = await state()
  assert(candidate.update)
  assert.equal(candidate.installedVersion, '1.0.0')
  assert.equal(candidate.generation, original.generation)
  assert.equal((await manage('update', original)).status, 409)
  writeFileSync(newer.archive, Buffer.alloc(newer.info.size))
  assert.equal((await manage('update')).status, 422)
  assert.equal((await state()).generation, original.generation)
  assert.equal((await run()).status, 200)
  newer.publish()
  assert.equal((await manage('disable')).status, 200)
  assert.equal((await manage('update')).status, 200)
  const after = await state()
  assert(!after.enabled && !after.update)
  assert.equal(after.installedVersion, '1.1.0')
  assert.notEqual(after.generation, candidate.generation)
  unlinkSync(join(home, '.specelys/market/catalog.json'))
  assert.equal((await manage('enable')).status, 200)
  assert.equal((await run({ generation: original.generation })).status, 409)
  assert.equal((await run()).status, 200)
  assert.deepEqual(leftovers(dirname(plugin)), [])
})
test('升级解包期间服务中断，重启可用旧版本，清理本次暂存，保留用户目录', async (t) => {
  const s = await sandbox(t, { direct: true })
  const base = dirname(s.plugin)
  const note = join(base, '.unrelated')
  writeFileSync(note, 'preserve')
  const first = await s.state()
  const pack = makePackage(s.home, '1.2.0', {
    extra: (dir) => {
      writeFileSync(join(dir, 'payload.bin'), Buffer.alloc(32 * 1024 * 1024, 35))
      return ['payload.bin']
    },
  })
  pack.publish()
  const pending = s.manage('update').catch((e) => e)
  let seen = false
  for (let i = 0; i < 1500 && !seen; i++) {
    seen = leftovers(base).some((n) => existsSync(join(base, n, 'contents', 'payload.bin')))
    if (!seen) await wait(2)
  }
  assert(seen, '未进入临时解包阶段')
  await s.halt('SIGKILL')
  await pending
  await s.start()
  assert.equal((await s.state()).generation, first.generation)
  assert.equal((await s.run()).status, 200)
  assert.deepEqual(leftovers(base), [])
  assert.equal(readFileSync(note, 'utf8'), 'preserve')
  assert.equal((await s.manage('update')).status, 200)
  assert.equal((await s.state()).installedVersion, '1.2.0')
})

test('旧版显式限定范围仍生效，扩大可用范围不使原先的工程失效，凭据不能伪造', async (t) => {
  const { home, id, headers, url, post, first, state, run } = await sandbox(t, { absent: true })
  const project = crypto.randomUUID(),
    other = crypto.randomUUID()
  const send = (endpoint, bytes) =>
    fetch(url + '/api/plugins/' + endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/gzip' },
      body: bytes,
    })
  const preview = await (await send('preview', first.bytes)).json()
  assert.equal(preview.digest, first.info.sha256)
  assert.equal(preview.id, id)
  assert.equal((await state()).installed, false)
  const replacement = makePackage(home, '1.0.0', { manifest: { name: 'unrelated new bytes' } })
  assert.equal(
    (await send('import?project=' + project + '&digest=' + preview.digest, replacement.bytes))
      .status,
    409,
  )
  assert.equal((await state()).installed, false)
  assert.equal(
    (await send('import?project=' + project + '&digest=' + preview.digest, first.bytes)).status,
    200,
  )
  const record = await state()
  assert.deepEqual(record.projects, [project])
  const describe = (p) =>
    fetch(url + '/api/plugins/' + id + '/' + record.generation + '?project=' + p, { headers })
  assert.equal((await describe(project)).status, 200)
  assert.equal((await describe(other)).status, 403)
  assert.equal((await run({ fields: { workbench: other } })).status, 403)
  assert.equal(
    (await run({ fields: { actor: 'agent', ticket: crypto.randomUUID(), workbench: project } }))
      .status,
    403,
  )
  assert.equal((await run({ fields: { actor: 'agent', workbench: project } })).status, 403)
  assert.equal((await run({ fields: { actor: 'human', workbench: project } })).status, 200)
  assert.equal(
    (
      await post('/api/plugins', {
        id,
        generation: record.generation,
        action: 'include',
        project: other,
      })
    ).status,
    200,
  )
  assert.equal((await describe(project)).status, 200)
  const updated = await state()
  assert.equal(updated.generation, record.generation)
  assert.deepEqual(updated.projects, [project, other])
  assert.equal(
    (await post('/api/plugins', { id, generation: updated.generation, action: 'exclude', project }))
      .status,
    200,
  )
  assert.equal((await run({ fields: { workbench: project } })).status, 403)
  assert.equal((await run({ fields: { workbench: other } })).status, 200)
  const limited = await state()
  assert.equal(limited.generation, updated.generation)
  assert.equal(
    (await post('/api/plugins', { id, action: 'all', generation: limited.generation })).status,
    200,
  )
  const global = await state()
  assert.equal(global.generation, limited.generation)
  assert.equal(global.projects, null)
  assert.equal((await run({ fields: { workbench: project } })).status, 200)
  assert.equal((await run()).status, 200)
  assert.equal(
    (await post('/api/plugins', { id, action: 'include', generation: global.generation, project }))
      .status,
    400,
  )
})
test('无范围安装同时可用于独立工作台和任意全新项目，不创建项目记录', async (t) => {
  const { state, run, manage, post } = await sandbox(t, { absent: true })
  assert.equal((await manage('install')).status, 200)
  assert.equal((await state()).projects, null)
  assert.equal((await run()).status, 200)
  assert.equal((await run({ fields: { workbench: crypto.randomUUID() } })).status, 200)
  assert.equal((await (await post('/api/library', { action: 'index' })).json()).projects.length, 0)
})
test('可仅安装、随后启用，修改已核实清单不能扩展能力', async (t) => {
  const { url, id, headers, post, first, state, plugin } = await sandbox(t, { absent: true })
  const project = crypto.randomUUID()
  const response = await fetch(
    url + '/api/plugins/import?project=' + project + '&disabled=true&digest=' + first.info.sha256,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/gzip' },
      body: first.bytes,
    },
  )
  assert.equal(response.status, 200)
  const record = await state()
  assert.ok(record.installed && !record.enabled)
  assert.equal(
    (await post('/api/plugins', { id, project, action: 'enable', generation: record.generation }))
      .status,
    200,
  )
  const current = await state()
  assert(current.enabled)
  const manifest = join(plugin, 'sps.json')
  writeFileSync(manifest, readFileSync(manifest, 'utf8') + ' ')
  const res = await fetch(
    url + '/api/plugins/' + id + '/' + current.generation + '?project=' + project,
    { headers },
  )
  assert.equal(res.status, 409)
})
test('独立工作台一次性写出凭据固定目录、工作范围和工程，不能变造、重放或新增项目', async (t) => {
  const { home, post, run, id, state } = await sandbox(t)
  const folder = join(home, '单次保存')
  mkdirSync(folder)
  const scope = { kind: 'standalone', id: crypto.randomUUID() }
  const form = {
    scope,
    document: crypto.randomUUID(),
    instance: crypto.randomUUID(),
    job: crypto.randomUUID(),
    operation: 'save',
    output: '示例.draw',
    generation: (await state()).generation,
  }
  const target = async () =>
    (
      await (
        await post('/api/library', { action: 'outputTarget', folder, plugin: id, ...form })
      ).json()
    ).token
  const output = (destination, extra = {}) =>
    run({
      route: 'save',
      files: [new File(['drawing'], 'local')],
      fields: { ...form, destination, ...extra },
    })
  const first = await target()
  assert.ok(first)
  for (const change of [
    { document: crypto.randomUUID() },
    { scope: { ...scope, id: crypto.randomUUID() } },
    { output: '换名' },
    { projectId: crypto.randomUUID() },
  ]) {
    const r = await output(await target(), change)
    assert.ok(!r.ok || !(await r.json()).saved)
  }
  assert.deepEqual(readdirSync(folder), [])
  assert.equal((await (await output(first)).json()).saved, true)
  assert.equal(readFileSync(join(folder, form.output), 'utf8'), 'drawing')
  assert.ok((await (await output(first)).json()).error)
  assert.equal((await (await post('/api/library', { action: 'index' })).json()).projects.length, 0)
})

test('不执行不兼容的计算入口，安装后计算程序被替换时拒绝启动', async (t) => {
  const { home, plugin, first, offline, run } = await sandbox(t, { absent: true })
  const windows = makePackage(home, '1.0.0', { program: 'MZ not compatible' })
  const foreign = Buffer.alloc(64)
  foreign.set([127, 69, 76, 70, 2, 1, 1])
  foreign.writeUInt16LE(183, 18)
  const other = makePackage(home, '1.0.0', { program: foreign })
  for (const pkg of [windows, other]) assert.equal((await offline(pkg.bytes)).status, 422)
  assert.equal((await offline(first.bytes)).status, 200)
  assert.equal((await run()).status, 200)
  writeFileSync(join(plugin, 'run'), '#!/bin/sh\necho "{}" >response.json\n')
  assert.equal((await run()).status, 409)
})

test('v1 页面 32 MiB 边界与独立 PNG 图标限额互不挤占，不在宿主加载其他格式', async (t) => {
  const { home, plugin, id, url, headers, state, offline, manage } = await sandbox(t, {
    absent: true,
  })
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const build = (size, version = '1.0.0') =>
    makePackage(home, version, {
      extra(dir) {
        const title = '<title>Demo</title>'
        writeFileSync(join(dir, 'index.html'), title.padEnd(size, ' '))
        writeFileSync(join(dir, 'icon.png'), pixel)
        return ['icon.png']
      },
    })
  const limit = 32 * 1024 * 1024
  const tooLarge = await offline(build(limit + 1).bytes)
  assert.equal(tooLarge.status, 422)
  assert.equal((await state()).installed, false)
  const preview = (size) =>
    fetch(url + '/api/plugins/preview', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/gzip' },
      body: build(size).bytes,
    })
  assert.equal((await preview(limit - 1)).status, 200)
  assert.match((await tooLarge.json()).error, /32 MiB/)
  assert.equal((await offline(build(limit).bytes)).status, 200)
  const current = await state()
  assert(current.enabled)
  build(limit + 1, '1.1.0').publish()
  const rejected = await manage('update')
  assert.equal(rejected.status, 422)
  assert.match((await rejected.json()).error, /32 MiB/)
  assert.equal((await state()).generation, current.generation)
  assert.equal((await state()).installedVersion, '1.0.0')
  const gui = url + '/extensions/' + id + '/' + current.generation
  assert.equal((await fetch(gui, { headers })).status, 403)
  const loaded = await fetch(gui, { headers: { ...headers, 'Sec-Fetch-Dest': 'iframe' } })
  assert.equal(loaded.status, 200)
  assert.match(loaded.headers.get('content-security-policy'), /connect-src 'none'/)
  assert.equal((await loaded.arrayBuffer()).byteLength, limit)
  assert.equal(current.artwork, true)
  const read = () => fetch(url + '/icons/' + id + '/' + current.generation, { headers })
  const icon = await read()
  assert.equal(icon.headers.get('Content-Type'), 'image/png')
  assert.equal(icon.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()), pixel)
  const big = Buffer.from(pixel)
  big.writeUInt32BE(513, 16)
  for (const fake of [
    big,
    Buffer.concat([pixel, Buffer.alloc(128 << 10)]),
    Buffer.from('<svg><script/></svg>'),
  ]) {
    writeFileSync(join(plugin, 'icon.png'), fake)
    assert.equal((await state()).artwork, false)
    assert.equal((await read()).status, 422)
    assert.equal((await state()).enabled, true)
  }
})

test('无项目列表和内容指纹的 v1 原有安装记录保持可用，切换后旧代次失效', async (t) => {
  const { plugin, state, run, manage } = await sandbox(t)
  const file = join(plugin, '.sps-installed.json')
  const record = JSON.parse(readFileSync(file, 'utf8'))
  const { id, version, enabled, generation, digest } = record
  const old = JSON.stringify({ id, version, enabled, generation, digest })
  writeFileSync(file, old)
  assert.equal((await state()).enabled, true)
  assert.equal((await run({ fields: { workbench: crypto.randomUUID() } })).status, 200)
  assert.equal(readFileSync(file, 'utf8'), old)
  assert.equal((await manage('disable')).status, 200)
  assert.equal((await run({ generation })).status, 409)
  assert.equal((await manage('enable')).status, 200)
  assert.equal((await run()).status, 200)
  assert.equal((await run({ generation })).status, 409)
})
test('离线更新须绑定预检摘要、插件身份和旧代次，拒绝重放并保留原范围', async (t) => {
  const { home, url, headers, first, state, id } = await sandbox(t, { absent: true })
  const newer = makePackage(home, '1.0.1')
  const post = (q, body) =>
    fetch(url + '/api/plugins/import?' + new URLSearchParams(q), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/gzip' },
      body,
    })
  const project = crypto.randomUUID()
  assert.equal(
    (await post({ project, disabled: 'true', digest: first.info.sha256 }, first.bytes)).status,
    200,
  )
  const old = await state()
  const fields = { generation: old.generation, plugin: id, digest: newer.info.sha256 }
  for (const bad of [
    { generation: '0'.repeat(32) },
    { plugin: 'other' },
    { digest: '' },
    { project },
    { disabled: 'true' },
  ]) {
    assert.equal((await post({ ...fields, ...bad }, newer.bytes)).status, 409)
    assert.equal((await state()).generation, old.generation)
  }
  assert.equal((await post(fields, newer.bytes)).status, 200)
  const changed = await state()
  assert.equal(changed.installedVersion, '1.0.1')
  assert.deepEqual(changed.projects, [project])
  assert.equal(changed.enabled, false)
  assert.notEqual(changed.generation, old.generation)
  assert.equal((await post(fields, newer.bytes)).status, 409)
  assert.equal((await state()).generation, changed.generation)
})

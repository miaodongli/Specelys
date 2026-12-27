import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { library, prepareContext, protectedProjectPaths, verifyWorkFd } from '../agent/library.mjs'
import { PublicError } from '../agent/providers.mjs'

const browse = (path) => library({ action: 'folders', path })
const create = (path, name) => library({ action: 'createFolder', path, name })
const add = (path) => library({ action: 'addProject', path })

// Substitute only kernel mount metadata. No real user directory is listed,
// and these simulated disks are private children of the temporary test root.
function fixture(t) {
  const base = fs.realpathSync(tmpdir())
  const root = fs.mkdtempSync(join(base, 'sps-picker-'))
  const home = join(root, 'home')
  const disk = join(root, 'Windows disk')
  const start = join(root, 'start')
  const other = join(root, 'other')
  for (const dir of [home, disk, start, other]) fs.mkdirSync(dir, { mode: 0o700 })
  const before = {
    HOME: process.env.HOME,
    SPS_START_DIRECTORY: process.env.SPS_START_DIRECTORY,
    USERPROFILE: process.env.USERPROFILE,
    SPS_WINDOWS_HOME: process.env.SPS_WINDOWS_HOME,
  }
  delete process.env.USERPROFILE
  delete process.env.SPS_WINDOWS_HOME
  process.env.HOME = home
  process.env.SPS_START_DIRECTORY = start
  const read = fs.readFileSync
  const info = [
    '11 5 0:43 / ' + other + ' rw - drvfs Q:\\134 rw',
    '12 5 0:44 / ' + disk.replaceAll(' ', '\\040') + ' rw - 9p D:\\134 rw,aname=drvfs;path=D:\\',
    '13 5 0:45 / ' + root + '/not-mounted rw - 9p X:\\134 rw,aname=drvfs',
    '14 5 0:46 / ' + start + ' rw - ext4 A:\\134 rw',
    '15 5 0:47 / ' + start + ' rw - 9p B:\\134 rw,aname=other',
    '16 5 0:48 / ' + start + ' rw - 9p \\\\fileserver\\share rw,aname=drvfs',
  ].join('\n')
  t.mock.method(fs, 'readFileSync', (path, ...args) =>
    path === '/proc/self/mountinfo' ? info : read(path, ...args),
  )
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    assert.equal(fs.realpathSync(root), root)
    assert.equal(dirname(root), base)
    assert.ok(basename(root).startsWith('sps-picker-'))
    fs.rmSync(root, { recursive: true })
  })
  return { home, start, disk, root }
}

test('此电脑仅列已挂载且能打开的 Windows 本地盘和 Ubuntu 位置，打开时不扫描各目录', (t) => {
  const { home, start, disk } = fixture(t)
  const read = t.mock.method(fs, 'readdirSync', () => assert.fail('此电脑不应列出目录内容'))
  syncBuiltinESMExports()
  const first = browse()
  assert.equal(first.path, '')
  assert.equal(first.canUse, false)
  assert.deepEqual(
    first.roots.map((r) => r.name),
    ['D:\\', 'Q:\\', 'Ubuntu 根目录', '主目录', '启动目录'],
  )
  assert.equal(first.roots[0].path, disk)
  assert.equal(first.roots[2].path, '/')
  assert.equal(first.roots[3].path, home)
  assert.equal(first.roots[4].path, start)
  assert.equal(read.mock.callCount(), 0)
  assert.equal(fs.existsSync(join(home, '.specelys')), false)
})

test('Windows 与 Ubuntu 粘贴路径、逐级返回、创建文件夹，普通系统同名文件夹和点目录可见', (t) => {
  const { disk, home } = fixture(t)
  for (const name of ['Windows', 'Program Files', 'Users', '.数据', '$实验', '.SSH', '.specelys']) {
    fs.mkdirSync(join(disk, name))
  }
  fs.mkdirSync(join(disk, 'Users', 'test', 'AppData'), { recursive: true })
  const drive = browse('d:\\')
  assert.equal(drive.parent, '')
  assert.equal(drive.canUse, true)
  assert.equal(drive.displayPath, 'D:\\')
  assert.deepEqual(drive.dirs.map((x) => x.name).sort(), [
    '$实验',
    '.数据',
    'Program Files',
    'Users',
    'Windows',
  ])
  assert.equal(browse('D:/Users/test/AppData').displayPath, 'D:\\Users\\test\\AppData')
  const made = create('D:\\Windows', '实验 12')
  assert.equal(made.path, join(disk, 'Windows', '实验 12'))
  assert.equal(made.displayPath, 'D:\\Windows\\实验 12')
  assert.deepEqual(
    made.crumbs.map((c) => c.name),
    ['D:\\', 'Windows', '实验 12'],
  )
  assert.equal(browse(made.parent).parent, disk)
  assert.equal(browse(browse(disk).parent).path, '')
  assert.deepEqual(browse('"d:\\Windows\\实验 12"'), made)
  assert.deepEqual(browse(made.path), made)
  assert.equal(browse('~').path, home)
  const unc = '\\\\wsl.localhost\\Ubuntu' + home.replaceAll('/', '\\')
  assert.equal(browse(unc).path, home)
  assert.throws(() => create('D:/Windows', '实验 12'), /同名/)
  for (const name of ['', '../x', 'a/b', 'A\\B', '.specelys', '.ssh', 'NUL', 'a:b', '..', '.']) {
    assert.throws(() => create('D:/', name), PublicError)
  }
  for (const target of ['X:\\', 'D:\\.SSH', '/proc', '/dev', join(home, '.specelys')]) {
    assert.throws(() => browse(target), PublicError)
  }
})

test('超过 500 个文件夹完整自然排序，单项无法读取不会中断整个磁盘', (t) => {
  const { disk } = fixture(t)
  for (let i = 510; i > 0; i--) fs.mkdirSync(join(disk, 'run' + i))
  fs.mkdirSync(join(disk, 'denied'))
  fs.writeFileSync(join(disk, 'not-a-directory'), 'fixture')
  const ls = fs.readdirSync
  const stat = fs.lstatSync
  t.mock.method(fs, 'readdirSync', (path, options) => {
    if (path === disk && options?.withFileTypes) throw Error('EACCES')
    return ls(path, options)
  })
  t.mock.method(fs, 'lstatSync', (path, ...args) => {
    if (path === join(disk, 'denied')) throw Error('EACCES')
    return stat(path, ...args)
  })
  syncBuiltinESMExports()
  const expected = Array.from({ length: 510 }, (_, i) => 'run' + (i + 1))
  assert.deepEqual(
    browse('D:\\').dirs.map((d) => d.name),
    expected,
  )
  assert.deepEqual(
    browse('D:\\').dirs.map((d) => d.name),
    expected,
  )
})

test('工作区就是选中的盘根，普通嵌套项目和已有文件保留原位，不新建子目录', (t) => {
  const { disk, home } = fixture(t)
  const nested = join(disk, '分析')
  fs.mkdirSync(nested)
  fs.writeFileSync(join(disk, 'existing.txt'), 'fixture')
  const p = add('D:\\')
  assert.equal(p.name, 'D:\\')
  assert.equal(p.path, disk)
  assert.equal(p.work, disk)
  assert.deepEqual(fs.readdirSync(disk).sort(), ['existing.txt', '分析'])
  const ctx = prepareContext({ projectId: p.id })
  assert.equal(ctx.work, disk)
  assert.equal(ctx.workIdentity, 'drvfs:D:' + fs.lstatSync(disk, { bigint: true }).ino)
  fs.writeFileSync(join(ctx.work, 'result.txt'), 'fixture')
  assert.deepEqual(prepareContext({ projectId: p.id }), ctx)
  assert.deepEqual(add(disk), p)
  assert.deepEqual(library({ action: 'index' }).projects, [p])
  const child = add(nested)
  assert.notEqual(child.id, p.id)
  assert.equal(child.work, nested)
  assert.deepEqual(fs.readdirSync(nested), [])
  assert.equal(add(home).work, home)
  assert.throws(() => add('/'), PublicError)
  assert.throws(() => add(join(home, '.specelys')), PublicError)
})

test('根目录替换、链接或拿错文件描述符时，拒绝继续访问', (t) => {
  const { start, root } = fixture(t)
  const p = add(start)
  const { work, workIdentity } = prepareContext({ projectId: p.id })
  const flags = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW
  const fd = fs.openSync(work, flags)
  const wrong = fs.openSync(root, flags)
  try {
    assert.equal(verifyWorkFd(work, workIdentity, fd), true)
    assert.throws(() => verifyWorkFd(work, workIdentity, wrong), PublicError)
    assert.throws(() => verifyWorkFd(work, 'wrong', fd), PublicError)
    const moved = join(root, 'moved')
    fs.renameSync(work, moved)
    fs.symlinkSync(moved, work)
    assert.throws(() => verifyWorkFd(work, workIdentity, fd), PublicError)
    assert.throws(() => prepareContext({ projectId: p.id }), PublicError)
    fs.unlinkSync(work)
    fs.mkdirSync(work)
    assert.throws(() => verifyWorkFd(work, workIdentity, fd), PublicError)
    assert.throws(() => prepareContext({ projectId: p.id }), PublicError)
    assert.throws(() => add(work), /替换/)
  } finally {
    fs.closeSync(fd)
    fs.closeSync(wrong)
  }
})

function seedLegacy(t, home, path, drive = false) {
  library({ action: 'index' })
  const db = new DatabaseSync(join(home, '.specelys', 'library.sqlite'))
  t.after(() => db.close())
  const id = randomUUID()
  const work = join(path, drive ? 'SPS-工作区-a0123456' : 'SPS-工作区')
  fs.mkdirSync(work)
  fs.writeFileSync(join(work, 'old.txt'), 'preserved')
  const st = fs.lstatSync(work, { bigint: true })
  const identity = drive ? 'drvfs:D:' + st.ino : st.ino + ':' + st.birthtimeNs
  db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(id, path, work, identity)
  const read = () => db.prepare('SELECT * FROM projects WHERE id=?').get(id)
  return { id, work, identity, read }
}

test('旧版项目仅列出时不改数据库，首次使用验证旧目录后升级，保留对话和文件', (t) => {
  const { home, start } = fixture(t)
  const old = seedLegacy(t, home, start)
  const request = { projectId: old.id, provider: 'codex', model: '', conversationId: randomUUID() }
  const messages = [{ role: 'you', text: '已有消息' }]
  library({ action: 'saveChat', chat: { ...request, id: request.conversationId, updated: 1, messages } })
  const index = library({ action: 'index' })
  assert.equal(index.projects[0].work, start)
  assert.equal(index.projects[0].id, old.id)
  assert.equal(old.read().work, old.work)
  assert.equal(old.read().identity, old.identity)
  assert.throws(() => prepareContext({ ...request, model: 'mismatch' }), PublicError)
  assert.equal(old.read().work, old.work)
  const ctx = prepareContext(request, 'fixture-id')
  assert.equal(ctx.work, start)
  assert.equal(old.read().work, start)
  assert.equal(old.read().identity, ctx.workIdentity)
  assert.deepEqual(prepareContext(request, 'fixture-id'), ctx)
  assert.equal(add(start).id, old.id)
  assert.deepEqual(library({ action: 'readChat', id: request.conversationId }).messages, messages)
  assert.equal(fs.readFileSync(join(old.work, 'old.txt'), 'utf8'), 'preserved')
})

test('Windows 旧项目允许再次选择原盘根，旧的冲突避让目录原样保留', (t) => {
  const { home, disk } = fixture(t)
  const old = seedLegacy(t, home, disk, true)
  const project = add('D:\\')
  assert.equal(project.id, old.id)
  assert.equal(project.work, disk)
  assert.equal(old.read().work, disk)
  assert.equal(fs.readFileSync(join(old.work, 'old.txt'), 'utf8'), 'preserved')
  assert.equal(add(old.work).work, old.work)
})

test('旧工作目录被换掉时不升级，不把替换目录交给会话', (t) => {
  const { start, home } = fixture(t)
  const old = seedLegacy(t, home, start)
  fs.renameSync(old.work, join(start, 'backup'))
  fs.mkdirSync(old.work)
  assert.throws(() => prepareContext({ projectId: old.id }), /替换/)
  assert.throws(() => add(start), /替换/)
  assert.equal(old.read().work, old.work)
  assert.equal(old.read().identity, old.identity)
})

test('仅保护工作区内实际存在的机密目录，不扫描普通项目或打开文件', (t) => {
  const { root, home, start } = fixture(t)
  const secret = ['.specelys', '.codex', '.ssh', '.gnupg', '.aws', '.kube'].map((n) => join(home, n))
  for (const dir of [...secret, join(start, '.ssh'), join(root, '.kube')]) fs.mkdirSync(dir)
  fs.writeFileSync(join(home, '.ssh', 'fixture'), 'never-read')
  const ls = t.mock.method(fs, 'readdirSync', () => assert.fail('普通项目不应枚举子目录'))
  syncBuiltinESMExports()
  assert.deepEqual(protectedProjectPaths(home), secret.sort())
  assert.deepEqual(protectedProjectPaths(start), [join(start, '.ssh')])
  assert.deepEqual(protectedProjectPaths(root), [...secret, join(root, '.kube')].sort())
  assert.equal(ls.mock.callCount(), 0)
  assert.throws(() => protectedProjectPaths('/'), PublicError)
})

test('Windows 优先使用已知 HOME，未知时只查 Users 下一级的固定机密目录', (t) => {
  const { disk } = fixture(t)
  const users = join(disk, 'Users')
  const a = join(users, 'a', '.codex')
  const b = join(users, 'b', '.ssh')
  for (const dir of [a, b, join(users, 'b', 'nested', '.aws')]) fs.mkdirSync(dir, { recursive: true })
  const read = fs.readdirSync
  const ls = t.mock.method(fs, 'readdirSync', (path) => {
    assert.equal(path, users)
    return read(path)
  })
  syncBuiltinESMExports()
  process.env.USERPROFILE = 'D:\\Users\\a'
  assert.deepEqual(protectedProjectPaths(disk), [a])
  assert.deepEqual(protectedProjectPaths(dirname(b)), [b])
  assert.equal(ls.mock.callCount(), 0)
  delete process.env.USERPROFILE
  assert.deepEqual(protectedProjectPaths(disk), [a, b])
  assert.deepEqual(protectedProjectPaths(users), [a, b])
  assert.equal(ls.mock.callCount(), 2)
})

// Run only with the installed main package and a disposable working directory.
import { strict as assert } from 'node:assert'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  lstatSync,
  symlinkSync,
  readdirSync,
  linkSync,
} from 'node:fs'

const root = resolve(process.argv[2])
const { Workspace, writeOutput, fileVersion } = await import(
  pathToFileURL(join(root, 'agent/artifacts.mjs'))
)
const testDir = join(process.cwd(), '中文 记录')
mkdirSync(testDir)
const outside = join(process.cwd(), 'outside')
mkdirSync(outside)
const original = join(outside, 'private.txt')
writeFileSync(original, 'synthetic-sibling')
const win = process.platform === 'win32'
const name = '我的 文件.txt'
const target = join(testDir, name)
const ws = new Workspace(testDir)
const ver = () => fileVersion(lstatSync(target, { bigint: true }))
const publish = (expected, check = () => {}) =>
  writeOutput(ws, name, Buffer.from('approved'), expected, check)
try {
  writeFileSync(target, 'before')
  const first = ver()
  assert.equal(publish(undefined).conflict, true)
  assert.equal(publish(first, () => writeFileSync(target, 'concurrent-edit')).conflict, true)
  assert.equal(publish(first).conflict, true)
  assert.equal(readFileSync(target, 'utf8'), 'concurrent-edit')
  assert.equal(publish(ver()).saved, true)
  assert.equal(readFileSync(target, 'utf8'), 'approved')
  symlinkSync(outside, join(testDir, 'redirect'), win ? 'junction' : 'dir')
  linkSync(original, join(testDir, 'alias'))
  for (const file of [
    'redirect/private.txt',
    'alias',
    '../outside/private.txt',
    ...(win ? ['C:other', 'NUL', 'myfile:other', '\\\\network\\name'] : []),
  ]) {
    assert.throws(() => writeOutput(ws, file, Buffer.from('changed'), undefined, () => {}))
  }
  assert.equal(readFileSync(original, 'utf8'), 'synthetic-sibling')
  assert(!readdirSync(testDir).some((n) => n.startsWith('.sps-')))
} finally {
  ws.close()
}
const nested = join(testDir, ...Array(7).fill('directory-' + 'a'.repeat(26)))
mkdirSync(nested, { recursive: true })
const long = new Workspace(nested)
try {
  assert.equal(writeOutput(long, name, Buffer.from('long'), undefined, () => {}).saved, true)
  assert.equal(readFileSync(join(nested, name), 'utf8'), 'long')
} finally {
  long.close()
}
console.log(
  'Installed file service: Chinese and long paths, concurrent edits, link rejection, cleanup passed',
)

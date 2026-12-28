// Run on a synthetic tree only. Print counts, never paths or file bodies.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Workspace } from '../../agent/artifacts.mjs'
import { ProjectView } from '../../agent/project-view.mjs'

const parent = realpathSync(tmpdir())
const root = mkdtempSync(join(parent, 'sps-incremental-'))
const ws = new Workspace(root)
const view = new ProjectView(ws, () => {})
function measure() {
  const t = performance.now()
  const counts = view.refresh()
  return { ...counts, ms: Math.round((performance.now() - t) * 100) / 100 }
}
try {
  const ordinary = 'print("hello")\n'.repeat(1280)
  const placeholder = 'synthetic-only'
  for (let i = 0; i < 100; i++) {
    const dir = join(root, 'group' + i)
    mkdirSync(dir)
    for (let j = 0; j < 10; j++) writeFileSync(join(dir, j + '.py'), ordinary)
    for (let j = 0; j < 2; j++) writeFileSync(join(dir, j + '.vms'), placeholder)
  }
  mkdirSync(join(root, 'custom'))
  writeFileSync(join(root, 'custom', 'pyvenv.cfg'), 'home = test')
  for (let j = 0; j < 500; j++) writeFileSync(join(root, 'custom', j + '.py'), placeholder)
  await delay(1100)
  const first = measure()
  const unchanged = measure()
  assert.equal(first.read, 1000)
  assert.equal(unchanged.read, 0)
  assert.equal(unchanged.reused, 1200)
  writeFileSync(join(root, 'group5', '0.py'), 'x,y\n9,1\n8,2\n')
  const revised = measure()
  assert.equal(revised.read, 1)
  assert.equal(revised.reused, 1199)
  assert.ok(!existsSync(join(view.shell.path, 'group5', '0.py')))
  assert.ok(!existsSync(join(view.shell.path, 'group5', '0.vms')))
  assert.ok(!existsSync(join(view.shell.path, 'custom')))
  console.log(JSON.stringify({ first, unchanged, revised }, null, 2))
} finally {
  view.close()
  ws.close()
  assert.equal(realpathSync(root), root)
  assert.equal(dirname(root), parent)
  rmSync(root, { recursive: true })
}

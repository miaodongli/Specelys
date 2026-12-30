// Optional integration test against two real installed trees. Only the
// synthetic temporary HOME is opened. Never pass an existing library file.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { join, dirname, resolve } from 'node:path'
import {
  readFileSync,
  statSync,
  readdirSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  renameSync,
} from 'node:fs'
import { pathToFileURL } from 'node:url'
import { sandbox } from './isolation-fixture.mjs'
import manifest from '../package.json' with { type: 'json' }
const previous = process.env.SPS_OLD_CLI
const candidate = process.env.SPS_CLI
const base = execFileSync(previous, ['--version'], { encoding: 'utf8' }).trim()
const priorWindow = /^0\.19\.[012](?:-|$)/.test(base)
const currentSchema = /^0\.19\.[12](?:-|$)/.test(base)
const schemaVersion = (path) => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare('PRAGMA user_version').get().user_version
  } finally {
    db.close()
  }
}
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const api = (cli, module) =>
  import(pathToFileURL(resolve(dirname(realpathSync(cli)), '..', 'agent', module + '.mjs')))
const snapshot = (path) => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    const tables = [
      ...(priorWindow
        ? [
            ...(currentSchema ? ['window_runs'] : []),
            'window_access',
            'window_turns',
            'workbench_visits',
            'saved_documents',
            'study_chats',
            'page_revisions',
            'study_pages',
            'study_changes',
            'local_only_files',
          ]
        : []),
      'projects',
      'chats',
      'preferences',
      'contexts',
      'research_sessions',
      'research_notes',
      'research_grants',
      'research_refs',
      'research_exposure',
      'studies',
      'permission_modes',
      'permission_events',
      'permission_grants',
    ]
    return Object.fromEntries(
      tables.map((table) => [
        table,
        db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all(),
      ]),
    )
  } finally {
    db.close()
  }
}
test('真实旧安装生成的合成库可升级、复核授权、原样回退，安装范围和连接不变', async (t) => {
  assert(previous && candidate)
  assert.match(base, /^0\.(?:18\.0|19\.[012])(?:-|$)/)
  assert.equal(
    execFileSync(candidate, ['--version'], { encoding: 'utf8' }).trim(),
    manifest.version,
  )
  process.env.SPS_CLI = previous
  const s = await sandbox(t, { absent: true })
  const home = s.home,
    config = join(home, '.specelys'),
    dbPath = join(config, 'library.sqlite')
  assert.notEqual(home, process.env.HOME)
  process.env.HOME = home
  process.env.SPS_TEST_RESPONSES_URL = 'http://127.0.0.1:1'
  const old = await api(previous, 'library')
  const folder = join(home, '测试目录')
  mkdirSync(folder)
  const projectId = old.library({ action: 'addProject', path: folder }).id
  const install = await s.post('/api/plugins', {
    action: 'install',
    project: projectId,
    id: s.id,
    sha256: s.first.info.sha256,
  })
  assert.equal(install.status, 200)
  const installed = await s.state()
  assert.deepEqual(installed.projects, [projectId])
  const saved = join(folder, 'project.shapes')
  writeFileSync(saved, '{"synthetic":true}')
  await s.halt()
  const provider = 'deepseek',
    model = 'deepseek-flash'
  mkdirSync(join(config, 'connections'), { mode: 0o700 })
  const key = join(config, 'connections', provider + '.json')
  writeFileSync(
    key,
    JSON.stringify({
      provider,
      id: 'upgrade-account',
      models: [{ id: model }],
      secret: 'sps-local-fixture',
      storage: 'file',
    }),
    { mode: 0o600 },
  )
  const source = randomUUID(),
    target = randomUUID()
  const chat = (id) => ({
    id,
    projectId,
    provider,
    model,
    updated: 1000,
    messages: [{ role: 'you', text: '旧版聊天仅供展示 ' + id }],
  })
  for (const id of [source, target]) old.library({ action: 'saveChat', chat: chat(id) })
  old.library({ action: 'preference', preference: { projectId, provider, model } })
  const manage = (op, fields = {}) => {
    const request = { action: 'research', projectId, conversationId: source, provider, model }
    const view = old.library({ ...request, op: 'view' }, 'upgrade-account')
    return old.library({ ...request, epoch: view.session.epoch, op, ...fields }, 'upgrade-account')
  }
  const study = manage('createStudy', { name: '旧课题' }).session.study
  const note = manage('add', { kind: 'condition', text: '固定温度条件' }).entries[0]
  manage('grant', { id: note.id, expected: note.status, target: { chat: target }, mode: 'read' })
  const oldContext = old.prepareContext(
    { ...chat(source), conversationId: source },
    'upgrade-account',
  )
  // Schema 20 knows each exchange's sources. A withdrawn source must stay
  // excluded even when the board and original recipient still match.
  const unavailable = { ids: [randomUUID()], study: oldContext.research.study ?? null }
  if (currentSchema)
    old.remember(oldContext, ['LEGACY_PRIVATE_REQUEST'], 'LEGACY_PRIVATE_REPLY', false, {
      basis: unavailable,
    })
  else old.remember(oldContext, ['LEGACY_PRIVATE_REQUEST'], 'LEGACY_PRIVATE_REPLY')
  const sketch = randomUUID()
  const doc = randomUUID()
  const work = (version) => ({ plugins: [{ id: s.id, document: doc, version }] })
  const draw = { ...chat(sketch), messages: [{ role: 'you', text: '保留空白 LEGACY_PUBLIC_191' }] }
  if (priorWindow) {
    const save = () => old.library({ action: 'saveChat', chat: draw })
    const prepare = (state) =>
      old.prepareContext({ ...draw, state, conversationId: sketch }, 'upgrade-account')
    save()
    old.remember(prepare(work(5)), [draw.messages[0].text], 'LEGACY_PLAN_191', true)
    const input = '沿岸画一排树 LEGACY_TASK_191'
    draw.messages.push({ role: 'agent', text: 'LEGACY_PLAN_191' }, { role: 'you', text: input })
    save()
    const seen = prepare(work(5))
    old.researchEvidence(seen, work(15), s.id, { ok: true, version: 15, resultId: randomUUID() })
    old.remember(seen, [input], 'LOCAL_UNCERTAIN_191', false, {
      ...(currentSchema
        ? {
            basis: unavailable,
            publicPart: {
              prompts: [input],
              answer: '操作次数 42，需要核验现场。',
              progress: {
                status: 'active',
                completed: 42,
                lastSuccess: { plugin: s.id, version: 15 },
              },
            },
          }
        : {}),
      task: {
        status: 'active',
        initialRequest: input,
        completed: 42,
        lastSuccess: { plugin: s.id, version: 15 },
      },
    })
    draw.messages.push(
      { role: 'agent', text: 'LOCAL_UNCERTAIN_191' },
      { role: 'tool', text: 'UNTRUSTED_BUBBLE_191' },
    )
    save()
  }
  const files = [
    key,
    join(config, 'market', 'catalog.json'),
    s.first.archive,
    join(s.plugin, '.sps-installed.json'),
    join(s.plugin, 'sps.json'),
    join(s.plugin, 'index.html'),
    saved,
  ]
  const hashes = files.map(hash)
  const before = snapshot(dbPath)
  assert.equal(before.chats.length, priorWindow ? 3 : 2)
  assert.equal(before.research_grants.length, 1)
  if (priorWindow) {
    assert.equal(before.window_turns.length, 3)
    assert.equal(schemaVersion(dbPath), currentSchema ? 20 : 19)
  } else assert.equal(before.contexts.length, 1)
  const inspect = async (cli) => {
    const child = spawn(cli, ['web', '--no-open'], {
      cwd: home,
      env: {
        PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        HOME: home,
        SPS_PORT: '0',
        SPS_TEST_RESPONSES_URL: process.env.SPS_TEST_RESPONSES_URL,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const closed = once(child, 'exit')
    try {
      const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) })
      const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0]
      const headers = { Origin: url, 'Content-Type': 'application/json', 'X-SPS': 'workbench' }
      const post = async (path, payload) =>
        (await fetch(url + path, { method: 'POST', headers, body: JSON.stringify(payload) })).json()
      const library = await post('/api/library', { action: 'index' })
      assert.equal(library.chats.length, priorWindow ? 3 : 2)
      assert.equal(library.projects[0].id, projectId)
      assert.equal(library.preference.model, model)
      assert(
        (await post('/api/agent/connections', { action: 'list' })).connections.some(
          (x) => x.provider === provider,
        ),
      )
      const state = (await (await fetch(url + '/api/plugins', { headers })).json()).plugins.find(
        (p) => p.id === s.id,
      )
      assert.equal(state.generation, installed.generation)
      assert.deepEqual(state.projects, [projectId])
    } finally {
      child.kill('SIGTERM')
      await closed
    }
  }
  await inspect(candidate)
  const next = await api(candidate, 'library')
  assert.deepEqual(snapshot(dbPath), before)
  const approved = next.prepareContext(
    { conversationId: target, projectId, provider, model },
    'upgrade-account',
  )
  assert.match(JSON.stringify(approved.layers), /固定温度条件/)
  const own = next.prepareContext(
    { conversationId: source, projectId, provider, model },
    'upgrade-account',
  )
  assert.doesNotMatch(JSON.stringify(own), /LEGACY_PRIVATE|旧版聊天/)
  assert.equal(next.library({ action: 'space', op: 'list', study }).notes[0].id, note.id)
  if (priorWindow) {
    assert.equal(schemaVersion(dbPath), 20)
    assert.deepEqual(next.library({ action: 'readChat', id: sketch }).messages, draw.messages)
    const recover = (identity, state) =>
      next.prepareContext({ ...draw, state, conversationId: sketch }, identity)
    for (const st of [undefined, work(5), work(15)]) {
      const restored = recover('upgrade-account', st)
      assert.match(JSON.stringify(restored.pairs), /LEGACY_PLAN_191/)
      assert.match(JSON.stringify(restored.pairs), /LEGACY_TASK_191/)
      assert.doesNotMatch(
        JSON.stringify(restored.pairs),
        /UNTRUSTED_BUBBLE|LOCAL_UNCERTAIN|LEGACY_PRIVATE/,
      )
      assert.equal(restored.layers.task.completed, 42)
      assert.equal(restored.layers.task.lastSuccess.validity, 'unavailable')
    }
    assert.deepEqual(recover('other-account').pairs, [])
    assert.deepEqual(snapshot(dbPath), before)
  }
  const backup = readdirSync(config).filter((f) =>
    f.startsWith('library.before-' + manifest.version + '.'),
  )
  if (currentSchema) {
    // Compatible schemas must not trigger spurious migrations or backups.
    assert.equal(backup.length, 0)
    assert.deepEqual(files.map(hash), hashes)
    await inspect(previous)
    assert.deepEqual(snapshot(dbPath), before)
    assert.deepEqual(files.map(hash), hashes)
    t.diagnostic(
      JSON.stringify({
        base,
        schema: 20,
        tables: Object.keys(before).length,
        files: files.length,
        backup: 0,
        restored: true,
      }),
    )
    return
  }
  assert.equal(backup.length, 1)
  assert.equal(statSync(join(config, backup[0])).mode & 0o077, 0)
  assert.deepEqual(files.map(hash), hashes)
  if (priorWindow) assert.equal(schemaVersion(join(config, backup[0])), 19)
  assert.deepEqual(snapshot(join(config, backup[0])), before)
  renameSync(dbPath, dbPath + '.upgraded')
  copyFileSync(join(config, backup[0]), dbPath)
  await inspect(previous)
  assert.deepEqual(snapshot(dbPath), before)
  assert.deepEqual(files.map(hash), hashes)
  if (priorWindow) {
    // Deliberately break one foreign key in the disposable, restored v19
    // database. The v20 schema and version must roll back together.
    const oldDb = new DatabaseSync(dbPath)
    oldDb.exec('PRAGMA foreign_keys=OFF')
    const id = randomUUID()
    oldDb.prepare('INSERT INTO research_refs(note,base) VALUES(?,?)').run(note.id, id)
    oldDb.close()
    assert.throws(() => next.library({ action: 'index' }), /未解析的引用|回退迁移/)
    assert.equal(schemaVersion(dbPath), 19)
    const after = new DatabaseSync(dbPath)
    assert(!after.prepare("SELECT 1 FROM sqlite_master WHERE name='window_runs'").get())
    assert.equal(after.prepare('PRAGMA foreign_key_check').all().length, 1)
    after.prepare('DELETE FROM research_refs WHERE note=? AND base=?').run(note.id, id)
    after.close()
    assert.deepEqual(snapshot(dbPath), before)
    assert.deepEqual(files.map(hash), hashes)
    t.diagnostic('v19 foreign key validation failure rolled back schema and user_version')
  }
  t.diagnostic(
    JSON.stringify({
      base,
      priorWindow,
      tables: Object.keys(before).length,
      files: files.length,
      backup: backup.length,
      originalContexts: before.contexts.length,
      restored: true,
    }),
  )
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { once } from 'node:events'
import { Desk } from '../web/src/desk.ts'
import {
  changeAppearance,
  loadAppearance,
  makeAppearance,
  readAppearance,
  subscribeAppearance,
} from '../web/src/appearance.ts'

const source = readFileSync(new URL('../sdk/v1.js', import.meta.url), 'utf8')

function fixture() {
  const messages = [],
    changes = [],
    vars = new Map(),
    dataset = {}
  const root = { dataset, style: { setProperty: (k, v) => vars.set(k, v) } }
  const parent = {}
  const port = { postMessage: (m) => messages.push(structuredClone(m)) }
  const window = {
    addEventListener(_, fn) {
      window.listen = fn
    },
  }
  runInNewContext(source, { window, parent, document: { documentElement: root } })
  const api = {
    execute() {},
    snapshot: () => ({ name: 'unsaved', dirty: true, version: 7, current: 'editing' }),
    appearanceChanged: (v) => changes.push(v),
  }
  return {
    sdk: window.SPS,
    messages,
    changes,
    vars,
    dataset,
    attach: (extra) => window.SPS.attach({ ...api, ...extra }),
    receive: (event) => port.onmessage({ data: { instance: 'test', ...event } }),
    connect: (appearance) =>
      window.listen({
        source: parent,
        ports: [port],
        data: { type: 'sps/1', instance: 'test', appearance },
      }),
    update: (appearance, instance = 'test') =>
      port.onmessage({ data: { type: 'appearance', instance, appearance } }),
  }
}

test('appearance/1 uses the same type scale as the shell', () => {
  for (const n of [12, 16, 18, 22]) {
    const a = makeAppearance(n, 'light')
    assert.equal(a.fontSize, n)
    assert.equal(a.uiSize, +(4 + n * 0.66).toFixed(2))
    assert.equal(a.subSize, +(3 + n * 0.66).toFixed(2))
    assert.equal(a.metaSize, +(3 + n * 0.6).toFixed(2))
    assert.equal(a.codeSize, +(2 + n * 0.8).toFixed(2))
    assert.notEqual(a.colors.surface, makeAppearance(n, 'dark').colors.surface)
  }
  for (const n of [0, -1, 11, 22.5, NaN, Infinity, 100]) {
    assert.equal(makeAppearance(n, 'dark').fontSize, 16)
  }
})

for (const early of [false, true]) {
  test('SDK applies initial appearance exactly once, attach first = ' + early, async () => {
    const f = fixture()
    if (early) f.attach()
    f.connect(makeAppearance(12, 'light'))
    if (!early) f.attach()
    assert.deepEqual(
      f.changes.map((a) => a.fontSize),
      [12],
    )
    assert.deepEqual(f.messages, [
      {
        type: 'ready',
        capabilities: ['appearance/1'],
        instance: 'test',
        state: { name: 'unsaved', dirty: true, version: 7, current: 'editing' },
      },
    ])
    assert.equal(f.vars.get('--sps-font-size'), '12px')
    await f.update(makeAppearance(22, 'dark'))
    await f.update(makeAppearance(22, 'dark'))
    assert.deepEqual(
      f.changes.map((a) => a.fontSize),
      [12, 22],
    )
    assert.equal(f.sdk.appearance, f.changes.at(-1))
    assert.ok(Object.isFrozen(f.sdk.appearance) && Object.isFrozen(f.sdk.appearance.colors))
    assert.equal(f.dataset.spsTheme, 'dark')
    assert.equal(f.vars.get('--sps-ui-size'), '18.52px')
    assert.equal(f.vars.get('--sps-color-on-accent'), f.sdk.appearance.colors.onAccent)
    assert.equal(f.messages.length, 1, 'no state, changed, worker or manual messages')
  })
}

test('SDK on an old host leaves local defaults intact and rejects malformed updates atomically', async () => {
  const f = fixture()
  f.connect(undefined)
  f.attach()
  assert.equal(f.sdk.appearance, null)
  const a = makeAppearance(18, 'dark')
  await f.update(a, 'foreign')
  for (const bad of [
    null,
    { version: 2 },
    { fontSize: 23 },
    { uiSize: NaN },
    { theme: 'auto' },
    { colors: { ...a.colors, onAccent: 'url(invalid)' } },
  ]) {
    await f.update(bad && { ...a, ...bad })
  }
  assert.equal(f.vars.size, 0)
  assert.equal(f.dataset.spsTheme, undefined)
  assert.equal(f.changes.length, 0)
  await f.update({ ...a, other: 'ignored', colors: { ...a.colors, other: 'ignored' } })
  assert.deepEqual(structuredClone(f.sdk.appearance), a)
  assert.equal(f.vars.size, 12)
  assert.equal(f.messages.length, 1)
})

function host(t, prefs = {}) {
  const vars = new Map()
  const media = Object.assign(new EventTarget(), { matches: false })
  const window = Object.assign(new EventTarget(), { matchMedia: () => media })
  const root = { style: { setProperty: (k, v) => vars.set(k, v) }, dataset: {} }
  const mocks = {
    window,
    document: { documentElement: root, querySelector: () => null },
    localStorage: {
      getItem: (k) => prefs[k] ?? null,
      setItem: (k, v) => {
        prefs[k] = v
      },
    },
  }
  for (const [key, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else delete globalThis[key]
    })
  }
  loadAppearance()
  return { vars, root, prefs, media, window }
}

test('preserves existing size, follows system only on request, survives blocked storage', (t) => {
  const { vars, media, root, prefs, window } = host(t, { 'sps.answer-size': '18' })
  assert.equal(vars.get('--answer-size'), '18px')
  assert.equal(vars.get('--ui-size'), '15.88px')
  media.matches = true
  media.dispatchEvent(new Event('change'))
  assert.equal(root.dataset.theme, 'light')
  changeAppearance('system')
  assert.equal(root.dataset.theme, 'dark')
  assert.equal(prefs['sps.answer-size'], '18')
  prefs['sps.answer-size'] = 'wrong'
  window.dispatchEvent(Object.assign(new Event('storage'), { key: 'sps.answer-size' }))
  assert.equal(vars.get('--answer-size'), '16px')
  Object.freeze(prefs)
  assert.equal(changeAppearance(22), false)
  assert.equal(readAppearance().appearance.fontSize, 22)
  assert.equal(vars.get('--answer-size'), '22px')
})

test(
  'handshake catches up changes before ready, opt-out and disposed slots stay silent',
  { timeout: 3000 },
  async (t) => {
    host(t)
    const desk = new Desk()
    t.after(subscribeAppearance(() => desk.syncAppearance()))
    function open(instance) {
      let greeting, peer, connected
      const ready = new Promise((resolve) => {
        connected = resolve
      })
      const slot = { instance, connected, document: 'draft' }
      desk.slots.set(instance, slot)
      desk.connect(slot, {
        contentWindow: {
          postMessage(hello, _, [port]) {
            greeting = hello
            peer = port
          },
        },
      })
      const messages = []
      peer.on('message', (m) => messages.push(m))
      t.after(() => {
        peer.close()
        slot.port.close()
      })
      return { slot, greeting, peer, ready, messages }
    }
    const guest = open('modern'),
      old = open('old')
    assert.equal(guest.greeting.appearance.fontSize, 16)
    changeAppearance(22)
    const state = { version: 3, dirty: true, name: 'test', current: 'testing' }
    const sync = once(guest.peer, 'message')
    old.peer.postMessage({ instance: 'old', type: 'ready', state })
    guest.peer.postMessage({
      instance: 'modern',
      type: 'ready',
      state,
      capabilities: ['appearance/1'],
    })
    await Promise.all([old.ready, guest.ready])
    assert.deepEqual((await sync)[0], {
      instance: 'modern',
      type: 'appearance',
      appearance: makeAppearance(22, 'light'),
    })
    changeAppearance(22)
    changeAppearance('system')
    const dark = once(guest.peer, 'message')
    changeAppearance('dark')
    assert.equal((await dark)[0].appearance.theme, 'dark')
    guest.slot.closed = true
    changeAppearance(16)
    for (const target of [guest, old]) {
      const end = once(target.peer, 'message')
      target.slot.port.postMessage('end')
      assert.equal((await end)[0], 'end')
      assert.deepEqual(target.slot.snapshot, state)
      assert.equal(target.slot.document, 'draft')
    }
    assert.equal(guest.messages.length, 3)
    assert.deepEqual(old.messages, ['end'])
  },
)

test('view/1 只有双向支持时才启用，旧工程和其他实例都不能改变当前视野', async () => {
  const f = fixture()
  const initial = { zoom: 1, x: 0, y: 0, selection: [] }
  const other = { zoom: 1.5, x: 12, y: 32, selection: [crypto.randomUUID()] }
  let view = initial
  f.attach({
    view: () => view,
    restoreView: (value) => {
      view = value
    },
    execute: () => assert.fail('恢复视野不应运行插件操作'),
  })
  f.connect(makeAppearance(16, 'dark'))
  assert.deepEqual(f.messages[0].capabilities, ['appearance/1', 'view/1'])
  await f.receive({ type: 'document', document: 'first' })
  await f.receive({ type: 'document', document: 'second' })
  await f.receive({ type: 'restoreView', document: 'first', view: other })
  await f.receive({ type: 'restoreView', document: 'second', instance: 'invalid', view: other })
  assert.equal(view, initial)
  await f.receive({ type: 'restoreView', document: 'second', view: other })
  assert.equal(view, other)
  assert.equal(f.messages.filter((m) => m.type === 'view').length, 3)
  assert.equal(f.messages.filter((m) => m.type === 'changed' || m.type === 'worker').length, 0)
  const legacy = fixture()
  legacy.attach({ view: () => initial })
  legacy.connect(makeAppearance(14, 'light'))
  assert.deepEqual(legacy.messages[0].capabilities, ['appearance/1'])
})

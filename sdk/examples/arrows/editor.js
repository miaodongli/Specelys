const instance = crypto.randomUUID()
const $ = (sel) => document.querySelector(sel)
let arrows = [],
  selected = 0,
  version = 0,
  dirty = false,
  name = '新建画布',
  gesture
const point = (p) =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every((n, i) => Number.isFinite(n) && n >= 0 && n <= [900, 560][i])
const selection = () => arrows.find((a) => a.id === selected)
const short = () => arrows.length + ' 支箭头' + (selected ? ' · 选中 ' + selected : '')
const svg = $('svg')
const current = () => ({ name, version, dirty, current: short() + ' · 版本 ' + version })
const receipt = (summary) => ({
  ok: true,
  code: 'ok',
  summary,
  version,
  resultId: instance + ':' + version,
})
const check = (ok, message) => {
  if (!ok) throw Error(message)
}
const stale = () => {
  throw Object.assign(Error('画布已修改，请重新读取'), { code: 'stale' })
}
const tell = (msg) => {
  $('output').textContent = msg
}
function draw(preview = arrows) {
  $('#drawing').innerHTML = preview
    .map(({ from: [a, b], to: [c, d], id }) => {
      const h = Math.hypot(c - a, d - b),
        r = (Math.atan2(d - b, c - a) * 180) / Math.PI
      const active = id === selected,
        color = active ? 'var(--active)' : 'var(--ink)'
      return `<g data-id="${id}" data-from="${a},${b}" data-to="${c},${d}" transform="translate(${a} ${b}) rotate(${r})">
      <path d="M0 0H${h}" stroke="transparent" stroke-width="35"/>
      <path d="M0 0H${h - 4} M${h - 24} -13L${h - 2} 0L${h - 24} 13" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      ${active ? `<circle r="7" stroke="${color}" stroke-width="2" fill="var(--paper)"/><circle cx="${h}" r="16" stroke="${color}" fill="none" stroke-dasharray="3 4"/>` : ''}</g>
      <text x="${(a + c) / 2}" y="${(b + d) / 2 - 20}" fill="${color}">#${id}</text>`
    })
    .join('')
  $('#reverse').disabled = $('#remove').disabled = !selected
  $('#measure').disabled = !arrows.length
  $('#status').textContent = arrows.length ? short() : '空白处拖动画箭头，拖动已有箭头可移动'
}
function translate(a, dx, dy) {
  const shift = ([x, y]) => [x + dx, y + dy]
  return { ...a, from: shift(a.from), to: shift(a.to) }
}
function validate(items) {
  check(
    Array.isArray(items) &&
      items.length <= 500 &&
      items.every(
        (a) => Number.isSafeInteger(a.id) && a.id > 0 && a.id < 1e9 && point(a.from) && point(a.to),
      ) &&
      new Set(items.map((a) => a.id)).size === items.length,
    '箭头无效或超出画布',
  )
}
function revise(summary, actor, edit = true) {
  version++
  if (edit) dirty = true
  draw()
  if (actor === 'human') SPS.changed(summary)
  tell(summary)
  return receipt(summary)
}
SPS.attach({
  snapshot: current,
  draft() {
    return new Blob([JSON.stringify({ schema: 1, arrows, selected, name, version })])
  },
  async restoreDraft(blob, { signal }) {
    const start = version
    const saved = JSON.parse(await blob.text())
    validate(saved.arrows)
    check(
      saved.schema === 1 &&
        typeof saved.name === 'string' &&
        Number.isSafeInteger(saved.version) &&
        saved.version >= 0 &&
        (!saved.selected || saved.arrows.some((a) => a.id === saved.selected)),
      '草稿不兼容',
    )
    signal.throwIfAborted()
    if (version !== start || dirty) stale()
    arrows = saved.arrows
    selected = saved.selected || 0
    version = saved.version
    name = saved.name
    dirty = true
    draw()
    tell('已恢复未保存的编辑')
  },
  saved: (path, v) => {
    if (v === version) {
      dirty = false
      name = path.split('/').pop()
    }
  },
  async execute(op, p, { actor, files, run, signal }) {
    const arrow = selection(),
      start = version
    if (op === 'open' || op === 'new') {
      const doc =
        op === 'new' ? { schema: 1, arrows: [], selected: 0 } : JSON.parse(await files[0].text())
      validate(doc.arrows)
      check(
        doc.schema === 1 && (!doc.selected || doc.arrows.some((a) => a.id === doc.selected)),
        '工程格式不兼容',
      )
      signal.throwIfAborted()
      arrows = doc.arrows
      selected = doc.selected || 0
      dirty = false
      name = files[0]?.name || '新建画布'
      return revise('已打开 ' + name, actor, false)
    }
    if (op === 'read') {
      if (p.resultId && p.resultId !== instance + ':' + version) stale()
      return { ...receipt(short()), data: { selected, arrows } }
    }
    if (op === 'save')
      return {
        ...receipt('画布已准备好'),
        name: name.endsWith('.arrows.json') ? name : '画布.arrows.json',
        output: new Blob([JSON.stringify({ schema: 1, selected, arrows })]),
      }
    if (op === 'add') {
      const a = { id: Math.max(0, ...arrows.map((x) => x.id)) + 1, from: p.from, to: p.to }
      validate([...arrows, a])
      arrows.push(a)
      selected = a.id
      return revise('已绘制 #' + selected, actor)
    }
    if (op === 'select') {
      check(
        arrows.some((a) => a.id === p.id),
        '未找到箭头',
      )
      selected = p.id
      return revise('已选中 #' + selected, actor, false)
    }
    if (op === 'measure' || op === 'reverse') {
      const items = op === 'reverse' ? [arrow] : arrows
      check(items.length && items[0], '请先选择箭头')
      const times = op === 'reverse' ? 1 : p.iterations || 1
      check(Number.isInteger(times) && times > 0 && times * items.length <= 3e8, '复测次数过大')
      const input = [op, items.length, times, ...items.flatMap((a) => [...a.from, ...a.to])].join(
        ' ',
      )
      const result = await run({}, [new File([input], 'input.txt')])
      signal.throwIfAborted()
      if (start !== version) stale()
      if (op === 'measure') {
        const info = '总长度 ' + result.total.toFixed(2) + ' px'
        tell(info)
        return receipt(info)
      }
      validate([{ ...arrow, ...result }])
      Object.assign(arrow, result)
      return revise('已反转选中的箭头 #' + selected, actor)
    }
    check(arrow, '请先选择箭头')
    if (op === 'move') {
      const next = translate(arrow, p.dx, p.dy)
      validate([next])
      Object.assign(arrow, next)
      return revise('已移动 #' + selected, actor)
    }
    if (op === 'remove') {
      arrows = arrows.filter((a) => a !== arrow)
      selected = 0
      return revise('已移除箭头', actor)
    }
    throw Error('操作无效')
  },
})
const act = (op, p = {}, files = []) =>
  SPS.action(op, p, files)
    .then((r) => tell(r.summary))
    .catch((e) => {
      draw()
      tell(e.message)
    })
const coords = (e) => {
  const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse())
  return [Math.round(x), Math.round(y)]
}
svg.onpointerdown = (e) => {
  if (e.button !== 0) return
  const id = Number(e.target.closest('[data-id]')?.dataset.id) || 0
  gesture = { from: coords(e), id }
  svg.setPointerCapture(e.pointerId)
}
svg.onpointermove = (e) => {
  if (!gesture) return
  const { from, id } = gesture,
    to = coords(e)
  if (!point(to) || !point(from)) return
  draw(
    id
      ? arrows.map((a) => (a.id === id ? translate(a, to[0] - from[0], to[1] - from[1]) : a))
      : [...arrows, { id: 0, from, to }],
  )
}
svg.onpointerup = async (e) => {
  if (!gesture) return
  const { id, from } = gesture,
    to = coords(e)
  gesture = null
  const dx = to[0] - from[0],
    dy = to[1] - from[1]
  if (id) {
    await act('select', { id })
    if (dx || dy) await act('move', { dx, dy })
  } else if (Math.hypot(dx, dy) > 30) await act('add', { from, to })
  else draw()
}
svg.onpointercancel = () => {
  gesture = null
  draw()
}
for (const op of ['new', 'reverse', 'remove', 'save']) $('#' + op).onclick = () => act(op)
$('#measure').onclick = () => act('measure', { iterations: Number($('#iterations').value) })
$('#open').onclick = () => $('#file').click()
$('#file').onchange = (e) => {
  if (e.target.files.length) void act('open', {}, [...e.target.files])
  e.target.value = ''
}
draw()

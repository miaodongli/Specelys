import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { Workspace } from '../agent/artifacts.mjs'
import { library, prepareContext, persistOutput } from '../agent/library.mjs'
import { ProjectView } from '../agent/project-view.mjs'
import {
  identify,
  metadataHeader,
  fileKind,
  ordinaryContent,
  userType,
} from '../agent/identify.mjs'
import { receipt, makePrompt, checkText } from '../agent/contract.mjs'
import { privateOperation } from '../agent/release.mjs'

function fixture(t) {
  const parent = realpathSync(tmpdir())
  const root = mkdtempSync(join(parent, 'sps-source-test-'))
  const folder = join(root, 'mixed')
  mkdirSync(folder)
  const project = new Workspace(folder),
    view = new ProjectView(project, () => {})
  t.after(() => {
    view.close()
    project.close()
    assert.equal(realpathSync(root), root)
    assert.equal(dirname(root), parent)
    rmSync(root, { recursive: true })
  })
  return { folder, root, project, view, shell: view.shell.path }
}

test('识别优先级只用格式、文件名和已声明信息，冲突或无证据时询问', (t) => {
  const { folder } = fixture(t)
  for (const [path, tier, type, header] of [
    ['survey.vms', 1, 'XPS'],
    ['峰.SPA', 1, 'FTIR'],
    ['a.xrdml', 1, 'XRD'],
    ['a.mzml', 1, '质谱'],
    ['a.mpt', 1, '电化学'],
    ['a.wdf', 1, 'Raman'],
    ['a.fid', 1, 'NMR'],
    ['a.tga', 1, '热分析'],
    ['光电子.csv', 2, 'XPS'],
    ['谱 4000–400.csv', 2, 'FTIR'],
    ['12-0.xlsx', 2, '¹H NMR'],
    ['a.txt', 2, '¹³C NMR', 'Chemical shift (ppm) 220-0,Intensity'],
    ['a.csv', 2, 'XPS', 'Binding energy (eV), Intensity'],
    ['a.csv', 2, 'NMR', 'ppm,I'],
    ['b.tsv', 2, 'FTIR', 'Wavenumber (cm-1)\tAbsorbance'],
    ['c.csv', 2, 'UV-Vis', 'Wavelength,Absorbance'],
    ['c.csv', 2, 'Raman', 'Raman shift,Intensity'],
    ['d.csv', 2, 'XRD', '2θ, Counts'],
    ['e.csv', 2, '色谱', 'Retention time,Area'],
    ['f.csv', 2, '力学测试', 'Stress,Strain'],
    ['XPS_FTIR.csv', 3],
    ['a.xlsx', 3],
    ['a.jdx', 3],
    ['c.csv', 3, '', 'X,Y'],
    ['no-header.dat', 3],
    ['unknown.abc', 3],
  ]) {
    const row = identify(path, header)
    assert.equal(row.tier, tier, path)
    assert.equal(row.type, type || undefined, path)
    if (tier === 3) assert.equal(row.ask, true)
  }
  for (const [name, body, type] of [
    ['raw.csv', '4000,55\n2100,56\n400,3\n', undefined],
    ['raw.csv', '\uFEFF4000,55\n2100,56\n400,3\n', undefined],
    ['raw.csv', 'X,Y\n4000,77\n400,5', undefined],
    ['raw.csv', '\uFEFF"Energy (eV)",I\n12,0\n', 'XPS'],
    ['raw.csv', 'X,Y\nBinding energy (eV),I\n', undefined],
    [
      'raw.jdx',
      '##TITLE=private\r\n##FIRSTX=4000\r\n##LASTX=400\r\n##XYDATA=(X++)\r\n##XUNITS=eV\r\n',
      'FTIR',
    ],
  ]) {
    const file = join(folder, name)
    writeFileSync(file, body)
    const fd = openSync(file, 'r')
    try {
      const safe = identify(name, metadataHeader(fd, name))
      assert.equal(safe.type, type)
      assert.doesNotMatch(JSON.stringify(safe), /private|energy|4000|2100|TITLE/i)
    } finally {
      closeSync(fd)
    }
  }
  assert.equal(userType('第一列是什么类型？'), false)
  assert.equal(userType('可能是红外还是 XPS？'), false)
  assert.equal(userType('这是红外吸光度谱'), true)
  assert.equal(userType('请处理 a.csv'), false)
})

test('在同一项目读写普通文件，原件、隐藏目录、软硬链接、改名的数据和新出现的原件均不可见', (t) => {
  const { folder, view, shell } = fixture(t)
  mkdirSync(join(folder, 'sub'))
  for (const file of [
    'sub/run.py',
    'draft.txt',
    'paper.tex',
    'readme.md',
    'settings.json',
    'analysis.F90',
    'README',
    'index.ts',
    'makefile',
  ])
    writeFileSync(join(folder, file), file.endsWith('json') ? '{"port":1000}' : 'ordinary')
  const protectedNames = [
    'source.csv',
    'unknown.xlsx',
    'run.vms',
    'trace.txt',
    'run.jdx',
    'run.spa',
    '.env',
    'secret.key',
    'source.csv.md',
  ]
  for (const path of protectedNames) writeFileSync(join(folder, path), 'NOT_VISIBLE')
  writeFileSync(join(folder, 'table.txt'), 'X,Y\n3.1234 0.3212\n9 0.5')
  writeFileSync(join(folder, 'table.json'), '{"x":[1.32,2.333],"y":[3.99,5.123]}')
  writeFileSync(join(folder, 'table.md'), 'metadata\n10.0,1.234\n20.0,1.235')
  linkSync(join(folder, 'run.jdx'), join(folder, 'link.txt'))
  symlinkSync(join(folder, 'source.csv'), join(folder, 'pretend.txt'))
  view.refresh()
  for (const path of [
    ...protectedNames,
    'table.txt',
    'table.json',
    'table.md',
    'link.txt',
    'pretend.txt',
  ])
    assert.ok(!existsSync(join(shell, path)), path)
  for (const file of [
    'sub/run.py',
    'draft.txt',
    'paper.tex',
    'readme.md',
    'settings.json',
    'analysis.F90',
    'README',
    'index.ts',
    'makefile',
  ])
    assert.ok(existsSync(join(shell, file)), file)
  writeFileSync(join(shell, 'draft.txt'), 'agent edit')
  mkdirSync(join(shell, 'out'))
  writeFileSync(join(shell, 'out/note.md'), 'generated')
  writeFileSync(join(folder, 'later.vms'), 'later')
  assert.ok(!existsSync(join(shell, 'later.vms')))
  view.flush()
  assert.equal(readFileSync(join(folder, 'out/note.md'), 'utf8'), 'generated')
  assert.equal(readFileSync(join(folder, 'draft.txt'), 'utf8'), 'agent edit')
  writeFileSync(join(folder, 'draft.txt'), 'edited elsewhere')
  view.refresh()
  assert.equal(readFileSync(join(shell, 'draft.txt'), 'utf8'), 'edited elsewhere')
  writeFileSync(join(folder, 'draft.txt'), 'human wins')
  writeFileSync(join(shell, 'draft.txt'), 'stale turn')
  assert.throws(() => view.flush(), /外部修改/)
  assert.equal(readFileSync(join(folder, 'draft.txt'), 'utf8'), 'human wins')
})

test('影子文件不能覆盖原件，换成链接也不能绕过，防止并行对话覆盖同名新文件', (t) => {
  const { folder, view, shell } = fixture(t)
  writeFileSync(join(folder, 'data.dat'), 'original')
  view.refresh()
  writeFileSync(join(shell, 'data.dat'), 'interloper')
  assert.throws(() => view.flush(), /保护/)
  assert.equal(readFileSync(join(folder, 'data.dat'), 'utf8'), 'original')
  renameSync(join(shell, 'data.dat'), join(shell, 'draft.md'))
  writeFileSync(join(folder, 'draft.md'), 'another tab')
  assert.throws(() => view.flush(), /外部修改/)
  assert.equal(readFileSync(join(folder, 'draft.md'), 'utf8'), 'another tab')
  renameSync(join(shell, 'draft.md'), join(shell, 'orig'))
  symlinkSync(join(folder, 'data.dat'), join(shell, 'leak.txt'))
  view.flush()
  assert.ok(!existsSync(join(folder, 'leak.txt')))
})

test('插件写出的文档只供本地，重命名仍隔离，未确认覆盖不能污染普通文档', (t) => {
  const { folder, view, root, shell } = fixture(t)
  const old = process.env.HOME
  process.env.HOME = root
  t.after(() => {
    process.env.HOME = old
  })
  const { id: projectId } = library({ action: 'addProject', path: folder })
  const request = { provider: 'openai', projectId }
  const context = prepareContext(request)
  const source = join(root, 'source')
  writeFileSync(join(folder, 'vendor.spa'), 'NOT_ORDINARY_TEXT')
  view.refresh(context.localOutputs)
  renameSync(join(folder, 'vendor.spa'), join(folder, 'guide.txt'))
  writeFileSync(source, 'EXPORT_SECRET')
  writeFileSync(join(folder, 'existing.txt'), 'ordinary')
  assert.equal(persistOutput({ projectId, source, path: 'existing.txt' }).conflict, true)
  assert.equal(persistOutput({ projectId, source, path: 'note.md' }).saved, true)
  renameSync(join(folder, 'note.md'), join(folder, 'new-name.md'))
  view.refresh(context.localOutputs)
  assert.equal(existsSync(join(shell, 'new-name.md')), false)
  assert.equal(existsSync(join(shell, 'guide.txt')), false)
  assert.equal(readFileSync(join(shell, 'existing.txt'), 'utf8'), 'ordinary')
})

test('原始点、工程标题、峰高样本、标注及报错正文不进入模型，可按要求返回派生字段', () => {
  const plugin = 'instruments'
  const request = makePrompt({
    text: '只做分析',
    state: { plugins: [{ id: plugin, name: 'Spectra', current: 'ORIGINAL_LABEL' }] },
  })
  assert.ok(!request.includes('ORIGINAL'))
  const op = (section) => ({
    tool: 'plugin_call',
    args: { plugin, operation: 'read', params: { section } },
  })
  const read = (section, data, text = '只做分析') =>
    receipt(
      {
        ok: true,
        code: 'ok',
        operation: 'read',
        mode: 'read',
        summary: 'ORIGINAL_LABEL',
        resultId: 'ORIGINAL_LABEL',
        data,
      },
      op(section),
      [text],
    )
  for (const section of [
    'points',
    'difference',
    'processed',
    'notes',
    'curve',
    'raw',
    'unknown',
    'screenshots',
  ]) {
    assert.equal(privateOperation(op(section).args), true)
    assert.equal(read(section, { rows: ['ORIGINAL_LABEL'] }, '允许读取原始数据').code, 'local_only')
  }
  assert.equal(read('summary', { section: 'points', rows: [] }).code, 'local_only')
  const peak = {
    section: 'peaks',
    total: 2,
    rows: [['A', 'absorbance', 32, 1738.1, 0.913579, 0.853, 0.672]],
    columns: ['id', 'unit', 'index', 'cm-1', 'y', 'height', 'prominence'],
    selectedPeak: 'A:32',
    analysis: { warnings: ['ORIGINAL_LABEL'], minSpacing: 30 },
    versions: [{ id: 'A', revision: 3, minSpacing: 30 }],
  }
  for (const [prompt, ok] of [
    ['计算一下', false],
    ['不要返回峰位', false],
    ['告诉我峰位和突出度并定位', true],
  ]) {
    const ans = read('peaks', peak, prompt)
    const str = JSON.stringify(ans)
    assert.doesNotMatch(str, /ORIGINAL|0\.913579|0\.853/)
    assert.equal(str.includes('1738.1'), ok)
    assert.equal(str.includes('0.672'), ok)
    assert.equal(ans.data.versions[0].minSpacing, 30)
  }
  const summary = read('summary', {
    rows: [
      {
        id: 'X1',
        status: 'ready',
        points: 1999,
        range: [12, 0],
        raw: 'ORIGINAL_LABEL',
        min: 1.23456,
        unit: 'eV',
        sample: 'ORIGINAL_LABEL',
        label: 'ORIGINAL_LABEL',
      },
    ],
  })
  assert.deepEqual(summary.data.rows, [{ id: 'X1', status: 'ready', points: 1999, unit: 'eV' }])
  const param = read('parameters', {
    rows: [
      {
        id: 'A',
        config: { peaks: { min_spacing: 32, source: [1, 2], samples: 'ORIGINAL_LABEL' } },
        warnings: ['ORIGINAL_LABEL'],
      },
    ],
  })
  assert.deepEqual(param.data.rows, [
    { id: 'A', config: { peaks: { min_spacing: 32 } }, warningCount: 1 },
  ])
  const failure = receipt({ ok: false, code: 'invalid', summary: 'ORIGINAL_LABEL' }, op('summary'))
  assert.deepEqual(failure, { ok: false, code: 'invalid' })
  assert.throws(() => checkText('A,B\n123,0.12\n234,0.33'), /未发送/)
  assert.equal(checkText('分析 X.csv 的数据，别保存'), '分析 X.csv 的数据，别保存')
})

test('公开盲测只返回明确准许的峰位、相对量和元素候选，隐藏原始值与材料标签', () => {
  const read = (data, request) =>
    receipt(
      { ok: true, code: 'ok', operation: 'read', mode: 'read', data },
      {
        tool: 'plugin_call',
        args: { plugin: 'fixture', operation: 'read', params: { section: data.section } },
      },
      [request],
    )
  const data = {
    section: 'survey',
    id: 'X1',
    status: 'review_required',
    energy: 'BE',
    prominence: 13.444,
    rows: [
      {
        ev: 111.42,
        prominence: 1269.343,
        y: 991.11,
        candidates: [
          {
            element: 'C',
            line: '1s',
            reference: 'solution',
            kind: 'chemical',
            reference_energy: 'BE',
            delta_ev: 0.23242,
          },
          { element: 'SECRET', line: '3s', reference: 'material' },
        ],
      },
      { ev: 224.616, prominence: 126.9343, y: 23.5, candidates: [] },
    ],
  }
  const result = read(data, '请用峰位、相对突出度和元素候选做鉴别').data
  assert.equal(result.energy, 'BE')
  assert.equal(result.rows[0].relativeProminence, 1)
  assert.equal(result.rows[1].relativeProminence, 0.1)
  assert.equal(result.rows[1].ev, 224.616)
  assert.deepEqual(result.rows[0].candidates, [
    { element: 'C', line: '1s', kind: 'chemical', reference_energy: 'BE', delta_ev: 0.232 },
  ])
  assert.doesNotMatch(
    JSON.stringify(result),
    /solution|material|SECRET|991\.11|1269|126\.9343|13\.444|"y":/,
  )
  const clean = read(data, '看看工作台状态')
  assert.doesNotMatch(JSON.stringify(clean), /111\.42|1269|candidates|element|relativeProminence/)
  const multiple = read(
    {
      section: 'peaks',
      columns: ['id', 'cm-1', 'y', 'prominence', 'area', 'index'],
      rows: [
        ['A', 1600, 123.45, 700, 299, 15],
        ['A', 1512, 66.66, 350, 149.5, 34],
        ['B', 1630, 15.4, 99, 811, 100],
      ],
    },
    '返回峰数、峰位、相对突出度和相对面积',
  ).data
  assert.deepEqual(multiple.rows[1], {
    id: 'A',
    'cm-1': 1512,
    relativeProminence: 0.5,
    relativeArea: 0.5,
  })
  assert.deepEqual(multiple.rows[2], {
    id: 'B',
    'cm-1': 1630,
    relativeProminence: 1,
    relativeArea: 1,
  })
  assert.doesNotMatch(JSON.stringify(multiple), /123.45|66.66|811|149.5|index/)
})

test('安全错误提示保留可纠正的区间错误和质控数量，不复述输入文件正文', () => {
  const call = { tool: 'plugin_call', args: { plugin: 'fixture', operation: 'fit' } }
  const r = receipt({ ok: false, code: 'region_range', summary: 'raw source label secret' }, call)
  assert.equal(r.code, 'region_range')
  assert.match(r.hint, /默认范围/)
  assert.doesNotMatch(JSON.stringify(r), /secret/)
  const unknown = receipt({ ok: false, code: 'secret_label', summary: 'sensitive header' }, call)
  assert.deepEqual(unknown, { ok: false, code: 'plugin_error' })
  const read = receipt(
    {
      ok: true,
      code: 'ok',
      mode: 'read',
      operation: 'read',
      data: {
        section: 'fit',
        issues: ['sensitive header'],
        status: 'converged',
        rows: [{ id: 'P1', center: 42.1, warnings: ['secret'] }],
      },
    },
    {
      tool: 'plugin_call',
      args: { plugin: 'fixture', operation: 'read', params: { section: 'fit' } },
    },
    ['只报告峰位'],
  )
  assert.equal(read.data.issueCount, 1)
  assert.equal(read.data.rows[0].warningCount, 1)
  assert.doesNotMatch(JSON.stringify(read), /secret|sensitive/)
})

test('明确请求的选区只允许单个小整数编号，禁止数组、坐标、明细及越权', () => {
  const read = (request, data, section = 'summary') =>
    receipt(
      { ok: true, code: 'ok', mode: 'read', operation: 'read', data },
      { tool: 'plugin_call', args: { plugin: 'demo', operation: 'read', params: { section } } },
      [request],
    ).data
  const sample = { selected: 1, arrows: [{ x: 135.2, y: 56.1 }], xy: [1, 2], text: 'private' }
  assert.deepEqual(read('读取当前选区。', sample), { section: 'summary', selected: 1 })
  for (const prompt of ['只做分析', '不要读取当前选区', '仅在本机显示选区'])
    assert.deepEqual(read(prompt, sample), { section: 'summary' })
  for (const selected of [-1, 1.23, 1e6, [1, 2], { v: 1 }])
    assert.equal(read('读取当前选区', { selected }).selected, undefined)
  assert.deepEqual(read('读取当前选区', { selected: 1, rows: [{ selected: 22 }] }), {
    section: 'summary',
    rows: [],
  })
  assert.equal(read('读取当前选区', sample, 'peaks').selected, undefined)
})

test('分别汇报只放行本轮请求的计数，明确否定和原始列继续拦截', () => {
  const page = {
    ok: true,
    code: 'ok',
    mode: 'read',
    operation: 'read',
    data: {
      section: 'summary',
      columns: ['id', 'peaks', 'minSpacing', 'y', 'height', 'title'],
      rows: [
        ['A', 7, 10, 0.123, 812.1, 'private'],
        ['B', 7, 35, 0.412, 861.3, 'hidden'],
      ],
    },
  }
  const call = {
    tool: 'plugin_call',
    args: { plugin: 'demo', operation: 'read', params: { section: 'summary' } },
  }
  const result = (...prompts) => receipt(page, call, prompts).data.rows
  const structural = [
    { id: 'A', minSpacing: 10 },
    { id: 'B', minSpacing: 35 },
  ]
  const counts = structural.map((r) => ({ ...r, peaks: 7 }))
  const request = '重读最终生效的参数和结果，分别汇报 A、B 的最小峰距、峰数、分析版本和状态。'
  assert.deepEqual(result(request), counts)
  assert.deepEqual(result('请分别汇报两份样品的峰数'), counts)
  assert.deepEqual(result('分别返回峰数'), counts)
  for (const prompt of [
    '别汇报峰数',
    '别向模型提供峰数',
    '不要分别汇报峰数',
    '请分别汇报状态，别返回峰数',
    '仅在本机显示峰数',
    '第一部分别汇报峰数',
    '分别汇报版本',
  ]) {
    assert.deepEqual(result(prompt), structural, prompt)
  }
  assert.deepEqual(result(request, '别再返回峰数'), structural)
})

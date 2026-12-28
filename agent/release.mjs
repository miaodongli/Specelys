// This is the final, model-facing boundary. The GUI still receives the original
// local receipt. A manifest's "read" flag is not permission to relay its contents.
const safeSections = new Set([
  'summary',
  'parameters',
  'status',
  'peaks',
  'fit',
  'quantify',
  'survey',
  'compare',
  'comparisons',
  'bands',
  'items',
])
const id =
  /^(?:[A-Z]{1,4}[0-9]{0,5}(?::\d{1,9})?|[a-zA-Z]\d{1,6}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/
const own = (obj, k) => obj != null && Object.hasOwn(obj, k)
const integer = (n) => Number.isSafeInteger(n) && n >= 0
const record = (v) => v && typeof v === 'object' && !Array.isArray(v)
const localOnly = () => ({
  ok: false,
  code: 'local_only',
  summary: '此内容仅在本机工作台可见。不要通过其他工具尝试读取。',
})
export function privateOperation(args) {
  if (
    /(^|[._-])(?:raw|source|samples|trace|waveform|processed|spectrum|curve|points?|difference|screenshot|image|pixels|binary|bytes|dump)(?:$|[._-])/i.test(
      args.operation,
    )
  )
    return true
  const p = args.params
  return own(p, 'section') && !safeSections.has(p.section)
}
export { localOnly }

const units =
  /^(?:[cC][pP][sS]|counts(?:\/s)?|absorbance|transmittance|a\.?u\.?|abs|%T|%|cm-1|cm⁻¹|eV|keV|nm|ppm|吸光度|透过率|强度|1\/cm|deg|°|Hz|s|mV|V|A|mA)$/i
const enums =
  /^(?:raw|ready|running|done|complete|completed|converged|failed|reviewed|binding|kinetic|survey|region|narrow|high_resolution|high-res|wide|peaks|fit|quantify|compare|bands|parameters|unknown|ok|pending|error|busy|active|selected|cancelled|stale|pass|warn|success|warning|not_run|insufficient)$/i
const configuration = new Set(
  'minSpacing min_spacing minDistance min_distance min_prominence prominence prominenceThreshold min_width max_width smoothing smooth polynomial window window_size polyorder order degree threshold sensitivity snr_min min_snr baseline iterations max_iterations tolerance sigma lambda normalize enabled automatic offset shift'.split(
    ' ',
  ),
)
const groups = new Set(
  'parameters config peaks preprocessing smoothing baseline normalization detection analysis'.split(
    ' ',
  ),
)

// Parameter values are user/algorithm choices, never arrays, free text, range
// endpoints or signal values. A plugin cannot grant itself extra fields here.
function config(obj, depth = 0) {
  if (!record(obj) || depth > 4) return
  const value = {}
  for (const [k, v] of Object.entries(obj)) {
    if (configuration.has(k) && (Number.isFinite(v) || typeof v === 'boolean')) value[k] = v
    else if (groups.has(k) && record(v)) {
      const nested = config(v, depth + 1)
      if (nested) value[k] = nested
    }
  }
  if (Object.keys(value).length) return value
}

// This grant can only be used for a single root selection identifier,
// never as an allowed column name in a table of readings.
const selectionNumber = Symbol('selection')
function permission(prompts) {
  const request = prompts.join('\n')
  // “分别汇报” contains “别汇报”. Disambiguate the adverb only at a
  // clause boundary or after 请. Keep other negatives and all grants intact.
  const denialText = request.replace(
    /(^|[请\s，。；！？、：,;!?:])分别(?=汇报|返回|显示|列出|输出|提供|读取)/gu,
    '$1逐一',
  )
  const denied =
    /(?:不(?:要|用|必|许)?|禁止|别|无需)(?:.{0,5})(?:提供|告诉|显示|列出|汇报|发送|上传|返回|读取|输出|上云|交给模型)|仅(?:在)?本(?:机|地)|local.only/i.test(
      denialText,
    )
  const grants = new Set()
  if (denied) return grants
  if (
    /(?:读取|核对|查看|显示|返回)(?:当前|现在的)?选区|(?:read|check|show) (?:the )?(?:current )?selection\b/i.test(
      request,
    )
  )
    grants.add(selectionNumber)
  // Match explicit fields in this turn alone. Never infer permission from
  // previous answers, the model's requested section, or a plugin notification.
  for (const [pattern, keys] of [
    [
      /峰位|峰位置|峰中心|中心位置|峰表|结合能|peak positions?|cent(?:er|re)s?/i,
      'cm-1 ev center position bindingEnergy binding_energy energy_eV center_eV position_eV',
    ],
    [/突出度|最突出|prominence/i, 'prominence'],
    [/元素候选|候选元素|元素归属|元素匹配|候选谱线|element(?:al)? candidates?/i, 'candidates'],
    [/相对突出度|归一化突出度|relative prominence/i, 'relativeProminence'],
    [/相对(?:峰)?面积|峰面积占比|relative area/i, 'area relativeArea'],
    [/半高宽|峰宽|fwhm|peak width/i, 'widthCm1 fwhm width fwhm_eV'],
    [/峰面积|积分面积|积分值|peak area/i, 'area integral'],
    [/信噪比|\bsnr\b/i, 'snr'],
    [/拟合误差|均方根误差|\brmse\b/i, 'rmse'],
    [
      /含量|比例|原子百分比|相对百分比|百分含量|原子比|fraction|atomic (?:ratio|percent)/i,
      'atomic_percent atom_percent percent fraction percentage relative_area area_fraction',
    ],
    [/相关系数|相似度|correlation/i, 'correlation similarity pearson cosine'],
    [/定位|选中|标(?:记|出)|focus|select|highlight/i, 'index selectedPeak'],
    [/峰数|多少个?峰|几个峰|寻峰|找峰|检出|峰位|峰表|peak count|find peaks/i, 'peaks'],
  ])
    if (pattern.test(request)) for (const key of keys.split(' ')) grants.add(key)
  return grants
}

// This runs after the irreversible field filter. The reviewer sees only
// field names and pseudonymous sample labels, never their derived values.
export function releaseScope(data, prompts) {
  if (!data) return
  const fields = new Set(),
    samples = new Set(),
    allowed = permission(prompts)
  for (const row of [data, ...(data.rows ?? [])]) {
    for (const key of Object.keys(row)) {
      if (!allowed.has(key) || ['index', 'selectedPeak'].includes(key)) continue
      fields.add(key)
      if (row.id && id.test(row.id)) samples.add(row.id)
    }
  }
  if (fields.size) return { fields: [...fields].sort(), samples: [...samples].sort() }
}

function structural(k, v) {
  if (['id', 'selected', 'reference', 'target'].includes(k) && typeof v === 'string' && id.test(v))
    return v
  if (
    ['status', 'kind', 'energy', 'operation'].includes(k) &&
    typeof v === 'string' &&
    enums.test(v)
  )
    return v
  if (k === 'energy' && ['BE', 'KE'].includes(v)) return v
  if (k === 'status' && ['review_required', 'not_converged', 'fixed', 'area_only'].includes(v))
    return v
  if (k === 'unit' && typeof v === 'string' && units.test(v)) return v
  if (['version', 'revision', 'ordinal', 'points', 'count'].includes(k) && integer(v)) return v
  if (k === 'reviewed' && typeof v === 'boolean') return v
  if (k === 'minSpacing' && (Number.isFinite(v) || v === null)) return v
}
// A reference candidate is a constrained symbol/transition pair. The database
// reference id can contain a material name, so never forward it or its notes.
function candidates(list) {
  if (!Array.isArray(list)) return
  const out = []
  for (const c of list) {
    if (
      !record(c) ||
      typeof c.element !== 'string' ||
      !/^[A-Z][a-z]?$/.test(c.element) ||
      typeof c.line !== 'string' ||
      !/^(?:[1-7][spdf](?:[13579]\/2)?|[KLMNO][KLMNO0-9,]+)$/i.test(c.line) ||
      c.line.length > 16
    )
      continue
    const candidate = { element: c.element, line: c.line }
    if (Number.isFinite(c.delta_ev)) candidate.delta_ev = Number(c.delta_ev.toFixed(3))
    if (['BE', 'KE'].includes(c.reference_energy)) candidate.reference_energy = c.reference_energy
    if (['chemical', 'edge', 'auger', 'line'].includes(c.kind)) candidate.kind = c.kind
    out.push(candidate)
    if (out.length === 8) break
  }
  return out
}
function relativeFields(result, grants, bySample) {
  for (const [source, key] of [
    ['prominence', 'relativeProminence'],
    ['area', 'relativeArea'],
  ]) {
    if (!grants.has(key)) continue
    // Never include absolute levels or the normalization denominator when the
    // user asked for relative values. A partial page is marked as such.
    delete result[source]
    const max = new Map()
    for (const item of result.rows ?? []) {
      const id = bySample ? item.id : 'page'
      if (Number.isFinite(item[source])) max.set(id, Math.max(0, max.get(id) ?? 0, item[source]))
    }
    for (const item of result.rows ?? []) {
      const limit = max.get(bySample ? item.id : 'page')
      if (limit > 0 && Number.isFinite(item[source]))
        item[key] = Number((item[source] / limit).toFixed(5))
      delete item[source]
    }
    if (max.size) result.relativeTo = bySample ? 'max_per_sample_in_page' : 'max_in_page'
  }
}
// Report how many checks the local operator should review, never the
// original strings (which can quote a source label, path or measurement).
function issueCounts(fields) {
  const counts = {}
  if (Array.isArray(fields?.warnings) && fields.warnings.length)
    counts.warningCount = fields.warnings.length
  if (Array.isArray(fields?.issues) && fields.issues.length)
    counts.issueCount = fields.issues.length
  return counts
}
function row(fields, section, grants) {
  const out = {}
  if (!record(fields)) return out
  for (const [k, v] of Object.entries(fields)) {
    let safe = structural(k, v)
    if (['config', 'parameters'].includes(k) && section === 'parameters') safe = config(v)
    if (grants.has(k)) {
      if (k === 'candidates' && section === 'survey') safe = candidates(v)
      else if (k === 'candidates' || k === 'relativeArea' || k === 'relativeProminence') continue
      else if (k === 'selectedPeak' && typeof v === 'string' && id.test(v)) safe = v
      else if (k === 'peaks' && integer(v)) safe = v
      else if (k === 'index' && section === 'peaks' && integer(v)) safe = v
      else if (
        !['summary', 'parameters', 'items', 'status'].includes(section) &&
        !['index', 'selectedPeak', 'peaks'].includes(k) &&
        Number.isFinite(v)
      )
        safe = v
    }
    if (safe !== undefined) out[k] = safe
  }
  return { ...out, ...issueCounts(fields) }
}
function readPage(data, args, prompts) {
  if (!record(data) || privateOperation(args)) return
  const section =
    args.params?.section ??
    (['read', 'inspect'].includes(args.operation) ? 'summary' : args.operation)
  if (!safeSections.has(section) || (data.section !== undefined && data.section !== section)) return
  const grants = permission(prompts)
  const result = { section, ...row(data, section, grants) }
  if (
    section === 'summary' &&
    grants.has(selectionNumber) &&
    !own(data, 'rows') &&
    integer(data.selected) &&
    data.selected <= 999999
  )
    result.selected = data.selected
  for (const k of ['total', 'offset', 'nextOffset']) {
    if (integer(data[k]) || (k === 'nextOffset' && data[k] === null)) result[k] = data[k]
  }
  if (Array.isArray(data.versions))
    result.versions = data.versions.slice(0, 128).map((v) => row(v, 'status', new Set()))
  if (record(data.analysis))
    result.analysis = { ...config(data.analysis), ...issueCounts(data.analysis) }
  const columns = data.columns
  if (Array.isArray(data.rows)) {
    result.rows = []
    for (const item of data.rows.slice(0, 128)) {
      let fields = item
      if (Array.isArray(item)) {
        if (
          !Array.isArray(columns) ||
          columns.length !== item.length ||
          columns.some((k) => typeof k !== 'string') ||
          new Set(columns).size !== columns.length
        )
          return
        fields = Object.fromEntries(columns.map((k, i) => [k, item[i]]))
      }
      const cleaned = row(fields, section, grants)
      if (Object.keys(cleaned).length) result.rows.push(cleaned)
    }
  }
  relativeFields(result, grants, Array.isArray(columns) && columns.includes('id'))
  return result
}

const knownFailures = new Set(
  'region_range quant_region invalid_range invalid_region irregular_grid invalid invalid_files invalid_input invalid_parameters invalid_params invalid_format unsupported_format invalid_receipt no_project no_result no_peaks no_data empty empty_project no_selection missing_input no_document missing_unit missing_files busy stale failed timeout cancelled interrupted invalid_offset not_found not_covered not_converged disabled plugin_error plugin_missing unknown_operation invalid_operation forbidden unsupported unavailable invalid_path read_failed write_failed conflict invalid_output invalid_state file_size file_changed page_too_large'.split(
    ' ',
  ),
)

const help = new Map([
  [
    'region_range',
    '处理区间无效、超出范围或点数不足。若操作允许省略区间，优先使用插件默认范围。不要连续猜测边界。',
  ],
  ['quant_region', '积分范围无效。先确认可用区间，不要重复猜测。'],
  ['invalid_range', '检查区间和单位。允许省略区间时优先使用插件默认值。'],
  ['invalid_region', '检查区间和单位。允许省略区间时优先使用插件默认值。'],
  ['irregular_grid', '坐标间隔不规则，请查阅操作说明。'],
  ['no_result', '当前尚无该项结果，请先完成对应操作。'],
  ['not_converged', '结果尚未收敛，不能作为已确认结论。'],
])
export function publicReceipt(raw, call, prompts) {
  // Descriptions and schemas are package metadata. The list of open projects
  // is filtered separately by the same function that prepares a user prompt.
  if (call?.tool === 'plugin_discover')
    return raw.ok
      ? { ok: true, code: 'ok', data: raw.data }
      : { ok: false, code: knownFailures.has(raw.code) ? raw.code : 'plugin_error' }
  const { ok, code, version, resultId } = raw
  const out = { ok, code: ok ? 'ok' : knownFailures.has(code) ? code : 'plugin_error' }
  if (!ok && help.has(out.code)) out.hint = help.get(out.code)
  if (integer(version)) out.version = version
  if (typeof resultId === 'string' && id.test(resultId)) out.resultId = resultId
  if (raw.data !== undefined) {
    out.data = readPage(raw.data, call.args, prompts)
    if (!out.data) return localOnly()
  }
  return out
}

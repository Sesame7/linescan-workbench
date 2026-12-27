import { check, lineCount, type Dataset, type Options, type Scalar } from './model.ts'
import type { ProfileTool } from './profile-tools.ts'
import { profileUnits, type Scale } from './scale.ts'
import { trackingOptions, edgeOptions, type Tracking, type EdgePair } from './locate.ts'
import { longitudinal } from './line-fit.ts'
import { zoneFit, type LineFit } from './straightness.ts'
import { seamOptions, type Seam } from './seam.ts'
import { contourOptions, type Contour } from './contour.ts'

export const seriesTools = {
  band: '区间统计',
  edges: '双边缘',
  difference: '两点差',
  step: '台阶',
  groove: '半高宽',
  seam: '焊缝 / 凸筋',
  joint: '间隙 / 面差',
  contour: '参考截面',
  extrema: '峰谷',
  profileLine: '拟合直线',
  arc: '拟合圆弧',
}
export type SeriesTool = ProfileTool | 'band' | 'edges' | 'seam' | 'joint' | 'contour'
export const usesFlanks = (tool: SeriesTool): tool is 'seam' | 'joint' =>
  tool === 'seam' || tool === 'joint'
export const levelLabel = (tool: SeriesTool) => (tool === 'joint' ? '测宽深度' : '测宽高度')
export const pairedBands = (tool: SeriesTool) => tool === 'step' || usesFlanks(tool)
/** Source columns inclusive. Scan lines [start,end) in acquisition order, never display order. */
export interface SweepSpec {
  tool: SeriesTool
  channel: Scalar
  pins: number[]
  edges?: EdgePair
  seam?: Seam
  contour?: Contour
  tracking?: Tracking
  start: number
  end: number
}
export interface SweepJob {
  spec: SweepSpec
  settings: Options
  scale: Scale
}
export interface Rule {
  metric: string
  low: number | null
  high: number | null
  consecutive: number
  minValid: number
}
interface Field {
  id: string
  name: string
  unit: string
  source?: string
  pitch?: number
}
export const zoneMetric = (id: string) => typeof id === 'string' && id.endsWith('_zone')
// A tool can report different quantities. Keep the tool as context only when
// the field itself doesn't already identify it.
export function seriesContext(tool: SeriesTool, field: string) {
  const label = seriesTools[tool]
  if (label.toLowerCase().split(' / ').includes(field.toLowerCase())) return ''
  return tool === 'joint' ? '接缝' : label
}
export function limitText({ low, high, metric }: Pick<Rule, 'low' | 'high' | 'metric'>, unit = '') {
  if (low === null && high === null) return '未设限'
  const range =
    zoneMetric(metric) && high !== null
      ? '公差带宽 ≤ ' + 2 * high
      : low === null
        ? '≤ ' + high
        : high === null
          ? '≥ ' + low
          : low + ' – ' + high
  return range + (unit ? ' ' + unit : '')
}
const tracks = new Map([
  ['center', '中心'],
  ['centroid', '加权中心'],
  ['first', '第一边缘'],
  ['last', '第二边缘'],
  ['mean', '均值'],
])
export function metricsFor(fields: Field[]): Field[] {
  return [
    ...fields,
    ...fields
      .filter(f => tracks.has(f.id))
      .map(f => ({
        source: f.id,
        id: f.id + '_residual',
        name: tracks.get(f.id) + '直线偏差',
        unit: f.unit,
      })),
    ...fields
      .filter(f => f.pitch && f.unit === 'mm')
      .map(f => ({
        source: f.id,
        id: f.id + '_zone',
        name: tracks.get(f.id) + '最小区域偏差',
        unit: f.unit,
        pitch: f.pitch,
      })),
  ]
}
export interface Series {
  spec: SweepSpec
  fields: Field[]
  values: Float64Array[]
  coverage: Float64Array
  /** Zero means the algorithm succeeded. Missing data are never replaced or interpolated. */
  failure: Uint8Array
  reasons: string[]
  offsets?: Float64Array
  matches?: Float64Array
  leftEdges?: Float64Array
  rightEdges?: Float64Array
  extremeCols?: { low: Int32Array; high: Int32Array }
}
export function contourColumn(s: Series, i: number, metric: string) {
  const v = s.extremeCols
  if (!v || !(v.low[i] >= 0)) return
  if (metric === 'lower') return v.low[i]
  if (metric === 'upper') return v.high[i]
  const a = Math.abs(s.values[1][i]),
    b = Math.abs(s.values[2][i])
  return a === b ? Math.min(v.low[i], v.high[i]) : a > b ? v.low[i] : v.high[i]
}
/** Locate the same measurement in the viewer and the report. Edges are
 * fractional sensor columns even when the width was measured in world X. */
export function seriesLocation(s: Series, i: number, metric: string) {
  const a = s.leftEdges?.[i],
    b = s.rightEdges?.[i]
  if (a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b))
    return { col: Math.round((a + b) / 2), edgeColumns: [a, b] as [number, number] }
  const col = contourColumn(s, i, metric)
  if (col !== undefined) return { col }
  const pins = s.spec.seam ? s.spec.pins.slice(1, 3) : s.spec.pins
  const mid = (Math.min(...pins) + Math.max(...pins)) / 2
  return { col: Math.round(mid + (s.offsets?.[i] || 0)), centerOnly: true }
}
export function contourDelta(s: Series, i: number) {
  const col = contourColumn(s, i, 'peak')
  return col === undefined ? NaN : s.values[col === s.extremeCols!.low[i] ? 1 : 2][i]
}
export const MAX_LINES = 2_000_000
type ProfileSource = Pick<Dataset, 'axis' | 'paired'> & { ordinate?: Dataset['ordinate'] | null }
export function profileInfo(ds: ProfileSource, channel: Scalar) {
  const measured = channel === 'height' && (ds.axis || ds.paired)
  const kind = ds.ordinate ?? (channel === 'image' ? 'gray' : ds.paired ? 'range' : 'z')
  const numeric = kind === 'range' || kind === 'z'
  const name = { gray: '灰度', range: 'R', z: 'Z', coverage: '有效率 (%)', mean: '均值' }[kind]
  return { name, numeric, measured }
}
export function fieldsFor(ds: ProfileSource, channel: Scalar, tool: SeriesTool, scale: Scale): Field[] {
  const { name, numeric, measured } = profileInfo(ds, channel)
  const xs = measured ? scale.x : scale.column
  const { xu, zu, unit } = profileUnits(name, numeric, measured, xs, numeric ? scale.z : undefined)
  const f = (id: string, title: string, u = zu): Field => ({
    id,
    name: title,
    unit: u,
    ...(scale.pitch && u === 'mm' && (id === 'center' || id === 'mean') ? { pitch: scale.pitch } : {}),
  })
  switch (tool) {
    case 'edges':
      return [
        f('width', '边缘间距', xu),
        f('center', '中心位置', xu),
        f('centroid', '加权中心', xu),
        f('first', '第一边缘', xu),
        f('last', '第二边缘', xu),
        f('contrast', '对比度', zu),
      ]
    case 'band':
      return [
        f('mean', '均值'),
        f('range', '峰谷差'),
        f('min', '最小值'),
        f('max', '最大值'),
        f('std', '标准差'),
      ]
    case 'difference':
      return [
        f('dx', measured ? 'ΔX' : '横向差', xu),
        f('delta', 'Δ' + name),
        ...(numeric && xu === zu ? [f('distance', '距离', xu)] : []),
      ]
    case 'step':
      return [f('step', numeric ? '台阶 Δ' + name : '均值差'), f('a', '平台 A'), f('b', '平台 B')]
    case 'groove':
      return [f('width', '半高宽', xu), f('depth', 'Δ' + name)]
    case 'contour':
      check(numeric && channel === 'height', '参考截面需要高度通道')
      return [
        f('peak', '最大绝对偏差'),
        f('lower', '最小偏差'),
        f('upper', '最大偏差'),
        f('rms', '偏差 RMS'),
        f('bias', '原始中位差'),
      ]
    case 'joint':
      check(numeric && channel === 'height', '接缝测量需要高度通道')
      return [
        f('gap', '间隙', 'mm'),
        f('flush', '面差', 'mm'),
        f('angle', '基面夹角', '°'),
        f('center', '中心位置', 'mm'),
        f('rms', '基面 RMS', 'mm'),
      ]
    case 'seam':
      check(numeric && channel === 'height', '焊缝测量需要高度通道')
      return [
        f('height', '余高', 'mm'),
        f('width', '阈值宽度', 'mm'),
        f('area', '阈上截面积', 'mm²'),
        f('dip', '下凹深度', 'mm'),
        f('center', '中心位置', 'mm'),
        f('runs', '凸起段数', '段'),
        f('rms', '基面 RMS', 'mm'),
      ]
    case 'extrema':
      return [f('range', '峰谷差'), f('spacing', '间距', xu), f('max', '峰值'), f('min', '谷值')]
    case 'profileLine':
    case 'arc':
      check(numeric, '拟合需要高度轮廓')
      return [
        tool === 'arc' ? f('radius', '半径', unit) : f('angle', '倾角', '°'),
        f('pv', '残差峰谷', unit),
        f('rms', 'RMS', unit),
        ...(tool === 'profileLine' ? [f('zone', '最小区域宽度', unit)] : []),
      ]
  }
}
export function checkSpec(ds: Dataset, spec: SweepSpec) {
  const { channel, tool, pins, start, end } = spec
  check((channel === 'height' || channel === 'image') && ds.defaults[channel], '缺少方案所需通道')
  check(Object.hasOwn(seriesTools, tool), '不支持的连续测量类型')
  check(
    Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      start < end &&
      end <= lineCount(ds),
    '扫描行范围无效',
  )
  check(end - start <= MAX_LINES, '单次最多测量 200 万行，请缩小范围')
  check(
    Array.isArray(pins) &&
      pins.length === (pairedBands(tool) ? 4 : 2) &&
      pins.every(k => Number.isSafeInteger(k) && k >= 0 && k < ds.cols),
    '测点列号超出范围',
  )
  const [a, b, c, d] = pins
  if (tool === 'contour') {
    check(channel === 'height' && profileInfo(ds, channel).numeric, '参考截面需要高度通道')
    check(Math.abs(a - b) >= 2, '截面对照至少需要三列')
    check(spec.contour, '请先记录或导入参考截面')
    const ref = contourOptions(spec.contour)
    check(!spec.tracking || ref.axis === 'column', '按实测位置比较时不能使用横向跟踪')
    if (ref.axis === 'column')
      check(Math.min(a, b) >= ref.x[0] && Math.max(a, b) <= ref.x.at(-1)!, '待测列超出参考截面')
  } else check(spec.contour === undefined, '此工具不使用参考截面')
  if (usesFlanks(tool)) {
    check(
      channel === 'height' && profileInfo(ds, channel).numeric,
      tool === 'joint' ? '接缝测量需要高度通道' : '焊缝测量需要高度通道',
    )
    check(b - a >= 2 && d - c >= 2 && c - b >= 3, '两侧基面各需至少 3 列，中间保留至少 2 列')
    check(spec.seam, tool === 'joint' ? '缺少接缝测量参数' : '缺少焊缝测量参数')
    seamOptions(spec.seam)
  } else check(spec.seam === undefined, '此工具不使用焊缝测量参数')
  if (tool === 'edges') {
    check(Math.abs(a - b) >= 2, '双边缘至少需要三列')
    check(spec.edges && !spec.tracking, '请设置边缘检测条件')
    edgeOptions(spec.edges)
  } else {
    check(spec.edges === undefined, '此工具不使用边缘参数')
    if (spec.tracking !== undefined) {
      const width = Math.max(...pins) - Math.min(...pins) + 1
      check(width < ds.cols, '跟踪区间需要留出横向余量')
      trackingOptions(spec.tracking, width)
    }
  }
  check(tool === 'band' || a !== b, '请选两个不同位置')
  if (tool === 'step')
    check(
      c !== d && (Math.max(a, b) < Math.min(c, d) || Math.max(c, d) < Math.min(a, b)),
      '需要两段不重叠的平台',
    )
  if (tool === 'arc' || tool === 'groove') check(Math.abs(a - b) >= 2, '区间至少需要三个采样点')
  if (tool === 'profileLine' || tool === 'arc')
    check(profileInfo(ds, channel).numeric, '拟合需要高度轮廓')
}
export function checkRule(rule: Rule, fields: Field[]) {
  const { low, high, consecutive, minValid } = rule
  const field = metricsFor(fields).find(f => f.id === rule.metric)
  check(field, zoneMetric(rule.metric) ? '最小区域法需要中心或高度均值及相应标定' : '该测量没有此项指标')
  check(
    [low, high].every(v => v === null || Number.isFinite(v)) &&
      (low === null || high === null || low <= high),
    '下限不能大于上限',
  )
  check(
    Number.isSafeInteger(consecutive) && consecutive >= 1 && consecutive <= MAX_LINES,
    '连续行数应为 1 到 200 万之间的整数',
  )
  check(Number.isFinite(minValid) && minValid >= 0 && minValid <= 100, '最低有效率应在 0 到 100% 之间')
  if (zoneMetric(field.id))
    check(
      consecutive === 1 &&
        ((low === null && high === null) ||
          (low !== null && high !== null && low === -high && Number.isFinite(2 * high))),
      '最小区域法要求对称限值并逐行检查',
    )
  return field
}

export const states = ['未判定', '正常', '偏低', '偏高', '无法测量', '短段偏低', '短段偏高'] as const
export function stateLabel(g: Grade, i: number) {
  const k = g.state[i]
  if (g.field.id === 'peak') {
    if (k === HIGH) return '超上限'
    if (k === LOW) return '低于下限'
    if (k === BRIEF_HIGH || k === BRIEF_LOW) return '短段超限'
  }
  return states[k]
}
export const UNRATED = 0,
  PASS = 1,
  LOW = 2,
  HIGH = 3,
  INVALID = 4,
  BRIEF_LOW = 5,
  BRIEF_HIGH = 6
export type Grade = ReturnType<typeof grade>
export function why(series: Series, rule: Rule, i: number) {
  if (series.failure[i]) return series.reasons[series.failure[i]]
  if (series.coverage[i] < rule.minValid) return '有效率不足'
  const counts = series.fields.findIndex(f => f.id === 'runs')
  if (counts >= 0) {
    const runs = series.values[counts][i]
    if (!runs) return '未达到测宽高度'
    if (runs > 1) return '有多个凸起，宽度或中心不唯一'
  }
  if (rule.metric.endsWith('_residual') || zoneMetric(rule.metric)) return '直线拟合需要至少 3 个有效行'
  return '该指标无法可靠测量'
}
/** Inclusive limits with a small floating-point tolerance at equality. Only
 * consecutive excursions on the same side count. A gap always ends a run. */
export function grade(series: Series, rule: Rule) {
  const { low, high, consecutive, minValid } = rule
  const field = checkRule(rule, series.fields)
  const index = series.fields.findIndex(f => f.id === (field.source ?? field.id))
  const raw = series.values[index]
  const include = (i: number) => !series.failure[i] && series.coverage[i] >= minValid
  const fit: LineFit | undefined = field.source
    ? field.pitch
      ? zoneFit(raw, include, field.pitch)
      : longitudinal(raw, include)
    : undefined
  const values = fit?.residuals ?? raw,
    count = values.length
  const limited = low !== null || high !== null
  const state = new Uint8Array(count)
  let valid = 0,
    min = Infinity,
    max = -Infinity,
    minimumAt = -1,
    maximumAt = -1,
    mean = 0,
    m2 = 0
  const less = (a: number, b: number) =>
    a < b && b - a > Number.EPSILON * 8 * Math.max(Math.abs(a), Math.abs(b))
  for (let i = 0; i < count; i++) {
    const value = values[i]
    if (series.failure[i] || series.coverage[i] < minValid || !Number.isFinite(value)) {
      state[i] = INVALID
      continue
    }
    const d = value - mean
    mean += d / ++valid
    m2 += d * (value - mean)
    if (value < min) {
      min = value
      minimumAt = i
    }
    if (value > max) {
      max = value
      maximumAt = i
    }
    state[i] =
      low !== null && less(value, low)
        ? LOW
        : high !== null && less(high, value)
          ? HIGH
          : limited
            ? PASS
            : UNRATED
  }
  // Compact offsets, even for a recording alternating good/bad on every line.
  const events: number[] = [],
    shorts: number[] = [],
    gaps: number[] = []
  let over = 0,
    brief = 0
  for (let i = 0; i < count; ) {
    const s = state[i]
    if (s < LOW) {
      i++
      continue
    }
    let end = i + 1
    while (
      end < count &&
      state[end] === s &&
      (s !== INVALID || why(series, rule, end) === why(series, rule, i))
    )
      end++
    if (s === INVALID) gaps.push(i)
    else if (end - i < consecutive) {
      shorts.push(i)
      state.fill(s === LOW ? BRIEF_LOW : BRIEF_HIGH, i, end)
      brief += end - i
    } else {
      events.push(i)
      over += end - i
    }
    i = end
  }
  const invalid = count - valid
  const verdict = over
    ? '超限'
    : invalid
      ? '测量不完整'
      : !limited
        ? '未设限'
        : brief
          ? '有短段偏差'
          : '正常'
  return {
    rule,
    field,
    fit,
    values,
    state,
    limited,
    count,
    valid,
    invalid,
    over,
    brief,
    events,
    shorts,
    gaps,
    verdict,
    minimumAt,
    maximumAt,
    min: valid ? min : NaN,
    max: valid ? max : NaN,
    mean: valid ? mean : NaN,
    deviation: valid ? Math.sqrt(Math.max(0, m2 / valid)) : NaN,
  }
}
export function interval(series: Series, g: Grade, start: number) {
  const kind = g.state[start]
  let end = start + 1,
    worst = start
  while (
    end < g.count &&
    g.state[end] === kind &&
    (kind !== INVALID || why(series, g.rule, end) === why(series, g.rule, start))
  ) {
    if (
      kind === LOW || kind === BRIEF_LOW
        ? g.values[end] < g.values[worst]
        : (kind === HIGH || kind === BRIEF_HIGH) && g.values[end] > g.values[worst]
    )
      worst = end
    end++
  }
  return { start, end, worst, kind }
}

import { check, lineCount, version, type Bounds, type Dataset, type Options } from './model.ts'
import type { Scale } from './scale.ts'
import { cloudAxes } from './scale.ts'
import { dimensions, type Layout } from './raw.ts'
import { checkCriteria, type Criteria } from './inspection.ts'
import { checkParameters, type Parameters } from './processing.ts'
import { checkRule, checkSpec, fieldsFor, type Rule, type SweepSpec } from './series.ts'
import type { Plane, XYZ } from './geometry.ts'
import { edgeOptions, trackingOptions } from './locate.ts'
import { checkedBox } from './window.ts'
import { checkedSurface, surfaceUnit, type SurfaceSpec } from './surface.ts'
import { checkedPartRule } from './part-rule.ts'
import { checkAlignment, type AlignmentSpec } from './alignment.ts'
import { checkTiming, type TimingSpec } from './timing.ts'
import { checkPattern, type PatternSpec } from './pattern.ts'

const schema = 'linescan-workbench/plan-1'
const extended = 'linescan-workbench/plan-2'
const formatFor = (a: PlanAction) =>
  a.kind === 'surface' ||
  a.kind === 'alignment' ||
  a.kind === 'timing' ||
  a.kind === 'pattern' ||
  (a.kind === 'series' && (a.spec.edges || a.spec.tracking || a.rule.metric.endsWith('_residual'))) ||
  (a.kind === 'processing' && a.params.rule)
    ? extended
    : schema
type Settings = Pick<
  Options,
  'reverse' | 'scan' | 'offset' | 'pitch' | 'step' | 'floor' | 'ceiling' | 'missing'
>
export type PlanAction =
  | { kind: 'pattern'; spec: PatternSpec }
  | { kind: 'timing'; spec: TimingSpec }
  | { kind: 'alignment'; spec: AlignmentSpec }
  | { kind: 'surface'; spec: SurfaceSpec }
  | { kind: 'series'; spec: SweepSpec; rule: Rule }
  | { kind: 'inspection'; criteria: Criteria }
  | { kind: 'processing'; params: Parameters; area: Bounds | null }
export interface Plan {
  schema: typeof schema | typeof extended
  version: string
  input: ReturnType<typeof layout>
  settings: Settings
  scale: Scale
  action: PlanAction
  unit: string
  allLines: boolean
}
function layout(ds: Dataset) {
  const { image, height } = ds.defaults
  return {
    cols: ds.cols,
    image: image?.type ?? null,
    height: height?.type ?? null,
    rgb: !!image?.rgb,
    paired: ds.paired,
    axis: ds.axis,
    points: ds.kind === 'points' ? ds.format : null,
    ordinate: ds.ordinate ?? null,
    preset: ds.reference ? 'reference' : ds.gauge ? 'gauge' : ds.strip ? 'strip' : ds.presets,
    raw: ds.raw ?? null,
  }
}
function filters({ reverse, scan, offset, pitch, step, floor, ceiling, missing }: Settings): Settings {
  return { reverse, scan, offset, pitch, step, floor, ceiling, missing }
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const issue = '检测方案内容无效'
export function documentOf(text: string) {
  check(text.length <= 65536, '方案文件过大')
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法解析检测方案 JSON')
  }
  check(
    object(data) && (data.schema === schema || data.schema === extended),
    '无法识别此检测方案或版本不兼容',
  )
  check(object(data.input) && object(data.action) && object(data.settings) && object(data.scale), issue)
  return data as unknown as Plan
}
export async function planText(file: File) {
  check(file.size <= 65536, '方案文件不能超过 64 KiB')
  return file.text()
}
export function rawLayout(text: string, size: number): Layout {
  const raw = documentOf(text).input.raw
  check(raw && object(raw), '此方案没有 RAW 布局')
  const { cols, mode, format, little, skip, stride } = raw
  check(typeof little === 'boolean' && (mode === 'image' || mode === 'height'), 'RAW 布局无效')
  const q = { cols, mode, format, little, skip, stride }
  dimensions(size, q)
  return q
}
function compatible(a: Plan['input'], ds: Dataset) {
  const b = layout(ds)
  check(a.cols === b.cols, '方案列数与当前数据不符')
  check(
    a.paired === b.paired &&
      a.axis === b.axis &&
      a.ordinate === b.ordinate &&
      a.rgb === b.rgb &&
      a.image === b.image &&
      a.height === b.height &&
      a.points === b.points,
    '方案的通道或数值格式与当前数据不符',
  )
  check(a.preset === b.preset, '方案所属的采集方向或样件类型不符')
  if (b.raw) {
    const x = b.raw
    check(
      object(a.raw) && (Object.keys(x) as (keyof Layout)[]).every(k => x[k] === a.raw![k]),
      'RAW 布局与方案不符，请重新打开数据',
    )
  } else check(a.raw === null, '此方案需要 RAW 数据')
}
function checkedScale(value: Scale) {
  const keys = ['column', 'pitch', 'z', 'x', 'xyz'] as const
  const scale: Scale = {}
  for (const k of keys)
    if (Object.hasOwn(value, k)) {
      const n = value[k]!
      check(Number.isFinite(n) && n > 0 && n <= 1e9, '方案标定值无效')
      scale[k] = n
    }
  check(Object.keys(value).length === Object.keys(scale).length, '未知的标定轴')
  return scale
}
function checkedSettings(value: Settings, ds: Dataset) {
  const out = filters(value)
  const { reverse, scan, offset, pitch, step, floor, ceiling, missing } = out
  check(
    typeof reverse === 'boolean' &&
      typeof scan === 'boolean' &&
      Number.isSafeInteger(offset) &&
      Math.abs(offset) <= 1e6 &&
      (offset === 0 || (ds.defaults.image && ds.defaults.height)) &&
      [pitch, step].every(n => Number.isFinite(n) && n > 0 && n < 1e9),
    '方案的采集参数无效',
  )
  check(
    [floor, ceiling, missing].every(n => n === null || Number.isFinite(n)) &&
      (floor === null || ceiling === null || floor <= ceiling),
    '方案的筛选范围无效',
  )
  return out
}
function copyPlane(value?: Plane) {
  if (value === undefined) return
  const xyz = (v: XYZ) => {
    check(object(v), '固定基准面无效')
    return { x: v.x, y: v.y, z: v.z }
  }
  check(object(value), '固定基准面无效')
  return { center: xyz(value.center), normal: xyz(value.normal) }
}
function readAction(
  ds: Dataset,
  action: PlanAction,
  scale: Scale,
  settings: Settings,
  allLines: boolean,
) {
  let checked: PlanAction,
    unit = ''
  if (action.kind === 'series') {
    check(ds.kind !== 'points' && lineCount(ds) > 1 && object(action.spec) && object(action.rule), issue)
    const { start, end, channel, pins, tool, edges, tracking } = action.spec
    if (allLines) check(start === 0 && Number.isSafeInteger(end) && end > 0, '方案的整段范围无效')
    check(typeof tool === 'string' && Array.isArray(pins) && pins.length <= 4, issue)
    const spec = {
      start: allLines ? 0 : start,
      end: allLines ? lineCount(ds) : end,
      channel,
      tool,
      pins: pins.slice(),
      ...(edges !== undefined ? { edges: edgeOptions(edges) } : {}),
      ...(tracking !== undefined
        ? { tracking: trackingOptions(tracking, Math.max(...pins) - Math.min(...pins) + 1) }
        : {}),
    }
    checkSpec(ds, spec)
    const { metric, low, high, consecutive, minValid } = action.rule
    const rule = { metric, low, high, consecutive, minValid }
    const fields = fieldsFor(ds, channel, tool, scale)
    unit = checkRule(rule, fields).unit
    checked = { kind: 'series', spec, rule }
  } else if (action.kind === 'surface' || action.kind === 'alignment' || action.kind === 'pattern') {
    check(object(action.spec) && object(action.spec.box), issue)
    const box = { ...action.spec.box }
    if (allLines) {
      check(box.top === 0 && Number.isSafeInteger(box.bottom) && box.bottom > 0, '方案的整段范围无效')
      box.bottom = lineCount(ds)
    }
    if (action.kind === 'pattern') {
      checked = { kind: 'pattern', spec: checkPattern(ds, { ...action.spec, box }) }
      unit = '个'
    } else if (action.kind === 'alignment') {
      checked = { kind: 'alignment', spec: checkAlignment(ds, { ...action.spec, box }) }
      unit = '行'
    } else {
      const spec = checkedSurface(ds, { ...action.spec, box })
      checked = { kind: 'surface', spec }
      unit = surfaceUnit(spec.channel, scale)
    }
  } else if (action.kind === 'timing') {
    check(ds.kind !== 'points' && ds.kind !== 'profile' && lineCount(ds) >= 2, '需要连续扫描行')
    check(!action.spec?.native || ds.embedded, '此方案需要 Profile 内置时序')
    checked = { kind: 'timing', spec: checkTiming(action.spec) }
    unit = '行'
  } else if (action.kind === 'inspection') {
    check(ds.kind !== 'points' && ds.kind !== 'profile' && object(action.criteria), issue)
    const { white, exposure, detail, coverage, jump } = action.criteria
    const criteria = { white, exposure, detail, coverage, jump }
    checkCriteria(criteria)
    checked = { kind: 'inspection', criteria }
  } else if (action.kind === 'processing') {
    check(
      (ds.kind === 'points' || ds.defaults.height) && ds.kind !== 'profile' && object(action.params),
      issue,
    )
    const { fixed, neighbors, search, tolerance, direction, offset, link, radius, minimum, anchors } =
      action.params
    check(Array.isArray(anchors) && !anchors.length, '方案不能引用旧点云索引')
    const params: Parameters = {
      neighbors,
      search,
      tolerance,
      direction,
      offset,
      link,
      radius,
      minimum,
      anchors: [],
    }
    if (fixed !== undefined) params.fixed = copyPlane(fixed)
    if (action.params.rule !== undefined)
      params.rule = checkedPartRule(action.params.rule, direction === 'objects')
    checkParameters(params)
    check(ds.kind !== 'points' || link !== 'grid', '无序点云不能按扫描相邻分区')
    let area: Bounds | null = null
    if (action.area !== null) {
      check(object(action.area) && ds.kind !== 'points', '点云选区无效')
      area = checkedBox(ds, action.area)
    }
    unit = cloudAxes(ds, { ...ds.defaults, ...settings }, scale).unit
    checked = { kind: 'processing', params, area }
  } else throw new Error('不支持的检测任务')
  return { action: checked, unit }
}

/** Deliberately omit paths, data, display stretch and previous decisions.
 * Only a complete acquisition is allowed to adapt to a different recording length. */
export function makePlan(ds: Dataset, opts: Options, cal: Scale, action: PlanAction): Plan {
  const settings = checkedSettings(opts, ds),
    scale = checkedScale(cal)
  const allLines =
    (action.kind === 'series' && action.spec.start === 0 && action.spec.end === lineCount(ds)) ||
    ((action.kind === 'surface' || action.kind === 'alignment' || action.kind === 'pattern') &&
      action.spec.box.top === 0 &&
      action.spec.box.bottom === lineCount(ds))
  const validated = readAction(ds, action, scale, settings, allLines)
  return {
    schema: formatFor(validated.action),
    version,
    input: layout(ds),
    settings,
    scale,
    allLines,
    ...validated,
  }
}
export function readPlan(text: string, ds: Dataset): Plan {
  const data = documentOf(text)
  compatible(data.input, ds)
  check(
    typeof data.allLines === 'boolean' &&
      (!data.allLines ||
        data.action.kind === 'series' ||
        data.action.kind === 'surface' ||
        data.action.kind === 'pattern' ||
        data.action.kind === 'alignment'),
    issue,
  )
  const settings = checkedSettings(data.settings, ds),
    scale = checkedScale(data.scale)
  const result = readAction(ds, data.action, scale, settings, data.allLines)
  check(data.unit === result.unit, '方案单位与标定不符')
  check(data.schema === formatFor(result.action), '检测方案格式与版本不符')
  return {
    schema: data.schema,
    version,
    input: layout(ds),
    settings,
    scale,
    allLines: data.allLines,
    ...result,
  }
}

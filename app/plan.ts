import { check, lineCount, version, type Bounds, type Dataset, type Options } from './model.ts'
import { wireUnit } from './locale.ts'
import type { Scale } from './scale.ts'
import { object, layout, compatible } from './source-layout.ts'
import { cloudAxes, checkedScale, checkedSettings, type Settings } from './scale.ts'
import { checkedLayout, type Layout } from './raw.ts'
import { checkCriteria, type Criteria } from './inspection.ts'
import { checkParameters, type Parameters } from './processing.ts'
import { checkRule, checkSpec, fieldsFor, type Rule, type SweepSpec } from './series.ts'
import type { Plane, XYZ } from './geometry.ts'
import { edgeOptions, trackingOptions } from './locate.ts'
import { seamScale, seamOptions } from './seam.ts'
import { contourOptions, contourScale } from './contour.ts'
import { checkedBox } from './window.ts'
import { checkedSurface, surfaceUnit, type SurfaceSpec } from './surface.ts'
import { checkedPartRule } from './part-rule.ts'
import { checkAlignment, type AlignmentSpec } from './alignment.ts'
import { checkTiming, embeddedTiming, type TimingSpec } from './timing.ts'
import { scanScale } from './motion.ts'
import { checkPattern, type PatternSpec } from './pattern.ts'
import { checkFlatness, type FlatnessSpec } from './flatness.ts'
import { checkedFeature, type FeatureSpec } from './feature.ts'
import { checkedRegister, type RegisterSpec } from './point-pair.ts'
import { distanceUnit } from './registration.ts'
import { checkedLaser, type LaserSpec } from './laser.ts'

const schema = 'linescan-workbench/plan-1'
const extended = 'linescan-workbench/plan-2'
const regional = 'linescan-workbench/plan-3'
const mappedPlan = 'linescan-workbench/plan-4'
const framedPlan = 'linescan-workbench/plan-5'
export const supportsMap = (s: unknown) => s === mappedPlan || s === framedPlan
const formatFor = (a: PlanAction, ds: Dataset) =>
  ds.raw?.prefix || ds.raw?.fields
    ? framedPlan
    : a.kind === 'flatness' ||
        (a.kind === 'laser' && a.spec.calibration) ||
        (a.kind === 'timing' && a.spec.sampling) ||
        (a.kind === 'series' && (a.spec.seam || a.spec.contour))
      ? mappedPlan
      : a.kind === 'register' ||
          a.kind === 'laser' ||
          (a.kind === 'surface' && (a.spec.peer?.pass || a.spec.peer?.block || a.spec.model)) ||
          (a.kind === 'series' && (a.rule.metric === 'zone' || a.rule.metric.endsWith('_zone')))
        ? regional
        : windowAction(a) ||
            a.kind === 'timing' ||
            (a.kind === 'series' &&
              (a.spec.edges || a.spec.tracking || a.rule.metric.endsWith('_residual'))) ||
            (a.kind === 'processing' && a.params.rule)
          ? extended
          : schema
export type PlanAction =
  | { kind: 'register'; spec: RegisterSpec }
  | { kind: 'laser'; spec: LaserSpec }
  | { kind: 'feature'; spec: FeatureSpec }
  | { kind: 'pattern'; spec: PatternSpec }
  | { kind: 'flatness'; spec: FlatnessSpec }
  | { kind: 'timing'; spec: TimingSpec }
  | { kind: 'alignment'; spec: AlignmentSpec }
  | { kind: 'surface'; spec: SurfaceSpec }
  | { kind: 'series'; spec: SweepSpec; rule: Rule }
  | { kind: 'inspection'; criteria: Criteria }
  | { kind: 'processing'; params: Parameters; area: Bounds | null }
export function windowAction(a: PlanAction): a is Extract<PlanAction, { spec: { box: Bounds } }> {
  return (
    a.kind === 'feature' ||
    a.kind === 'surface' ||
    a.kind === 'alignment' ||
    a.kind === 'pattern' ||
    a.kind === 'flatness'
  )
}
export interface Plan {
  schema: typeof schema | typeof extended | typeof regional | typeof mappedPlan | typeof framedPlan
  version: string
  input: ReturnType<typeof layout>
  settings: Settings
  scale: Scale
  action: PlanAction
  unit: string
  allLines: boolean
}
const issue = '检测方案内容无效'
export function documentOf(text: string) {
  check(text.length <= 512 * 1024, '方案文件过大')
  let data: unknown
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法解析检测方案 JSON')
  }
  check(
    object(data) &&
      (data.schema === schema ||
        data.schema === extended ||
        data.schema === regional ||
        supportsMap(data.schema)),
    '无法识别此检测方案或版本不兼容',
  )
  check(object(data.input) && object(data.action) && object(data.settings) && object(data.scale), issue)
  check(
    text.length <= 65536 || (supportsMap(data.schema) && data.action.kind === 'laser'),
    '方案文件过大',
  )
  return data as unknown as Plan
}
export async function planText(file: File) {
  check(file.size <= 512 * 1024, '方案文件不能超过 512 KiB')
  const text = await file.text()
  if (file.size > 65536) {
    try {
      if (supportsMap(documentOf(text).schema)) return text
    } catch {}
    throw new Error('普通方案文件不能超过 64 KiB')
  }
  return text
}
export function rawLayout(text: string, size: number): Layout {
  const raw = documentOf(text).input.raw
  check(raw && object(raw), '此方案没有 RAW 布局')
  return checkedLayout(size, raw)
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
    const { start, end, channel, pins, tool, edges, tracking, seam, contour } = action.spec
    if (allLines) check(start === 0 && Number.isSafeInteger(end) && end > 0, '方案的整段范围无效')
    check(typeof tool === 'string' && Array.isArray(pins) && pins.length <= 4, issue)
    const spec = {
      start: allLines ? 0 : start,
      end: allLines ? lineCount(ds) : end,
      channel,
      tool,
      pins: pins.slice(),
      ...(edges !== undefined ? { edges: edgeOptions(edges) } : {}),
      ...(seam !== undefined ? { seam: seamOptions(seam) } : {}),
      ...(contour !== undefined ? { contour: contourOptions(contour) } : {}),
      ...(tracking !== undefined
        ? { tracking: trackingOptions(tracking, Math.max(...pins) - Math.min(...pins) + 1) }
        : {}),
    }
    checkSpec(ds, spec)
    if (spec.seam) seamScale(scale, !!(ds.paired || ds.axis))
    if (spec.contour) contourScale(spec.contour, !!(ds.paired || ds.axis), scale)
    const { metric, low, high, consecutive, minValid } = action.rule
    const rule = { metric, low, high, consecutive, minValid }
    const fields = fieldsFor(ds, channel, tool, scale)
    unit = checkRule(rule, fields).unit
    checked = { kind: 'series', spec, rule }
  } else if (action.kind === 'register') {
    check(
      settings.floor === null && settings.ceiling === null,
      '点云对照按全部实测点运行，请移除显示筛选',
    )
    checked = { kind: 'register', spec: checkedRegister(ds, action.spec) }
    unit = distanceUnit(scale)
  } else if (action.kind === 'laser') {
    checked = { kind: 'laser', spec: checkedLaser(ds, action.spec) }
    unit = '%'
  } else if (windowAction(action)) {
    check(object(action.spec) && object(action.spec.box), issue)
    const box = { ...action.spec.box }
    if (allLines) {
      check(box.top === 0 && Number.isSafeInteger(box.bottom) && box.bottom > 0, '方案的整段范围无效')
      box.bottom = lineCount(ds)
    }
    if (action.kind === 'feature') {
      check(!action.spec.local || !allLines, '预定位置不能随扫描长度变化')
      const spec = checkedFeature(ds, { ...action.spec, box })
      checked = { kind: 'feature', spec }
      unit = spec.local ? '%' : '个'
    } else if (action.kind === 'flatness') {
      checked = { kind: 'flatness', spec: checkFlatness(ds, settings, scale, { ...action.spec, box }) }
      unit = 'mm'
    } else if (action.kind === 'pattern') {
      checked = { kind: 'pattern', spec: checkPattern(ds, { ...action.spec, box }) }
      unit = '个'
    } else if (action.kind === 'alignment') {
      check(!ds.cut?.motion, '请先在原始扫描上校对通道')
      checked = { kind: 'alignment', spec: checkAlignment(ds, { ...action.spec, box }) }
      unit = '行'
    } else {
      const spec = checkedSurface(ds, { ...action.spec, box })
      checked = { kind: 'surface', spec }
      unit = surfaceUnit(spec.channel, scale, spec.baseline)
    }
  } else if (action.kind === 'timing') {
    check(!ds.cut?.motion, '请在原始扫描上核对时序')
    check(ds.kind !== 'points' && ds.kind !== 'profile' && lineCount(ds) >= 2, '需要连续扫描行')
    check(
      !action.spec?.native || action.spec.native === embeddedTiming(ds),
      '此方案需要同单位的内置时序',
    )
    checked = { kind: 'timing', spec: checkTiming(action.spec, ds) }
    if (checked.spec.sampling?.kind === 'ply') scanScale(ds, scale)
    unit = '行'
  } else if (action.kind === 'inspection') {
    check(ds.kind !== 'points' && ds.kind !== 'profile' && object(action.criteria), issue)
    const { white, exposure, detail, coverage, jump, stripe } = action.criteria
    const criteria = { white, exposure, detail, coverage, jump, ...(stripe !== undefined && { stripe }) }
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
  return { action: checked, unit: wireUnit(unit) }
}

/** Omit paths, raw pixels, display stretch and previous decisions.
 * A feature plan includes the normalised block descriptor of the chosen template.
 * Only a complete acquisition is allowed to adapt to a different recording length. */
export function makePlan(ds: Dataset, opts: Options, cal: Scale, action: PlanAction): Plan {
  const settings = checkedSettings(opts, ds),
    scale = checkedScale(cal, ds)
  const allLines =
    (action.kind === 'series' && action.spec.start === 0 && action.spec.end === lineCount(ds)) ||
    (windowAction(action) &&
      (action.kind !== 'feature' || !action.spec.local) &&
      action.spec.box.top === 0 &&
      action.spec.box.bottom === lineCount(ds))
  const validated = readAction(ds, action, scale, settings, allLines)
  return {
    schema: formatFor(validated.action, ds),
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
      (!data.allLines || data.action.kind === 'series' || windowAction(data.action)),
    issue,
  )
  const settings = checkedSettings(data.settings, ds),
    scale = checkedScale(data.scale, ds)
  const result = readAction(ds, data.action, scale, settings, data.allLines)
  if (result.action.kind === 'surface' && result.action.spec.peer?.pass)
    check(
      data.input.first === ds.first && (ds.presets === 'out' || ds.presets === 'in'),
      '过车方案缺少正确的起始帧',
    )
  check(data.unit === result.unit, '方案单位与标定不符')
  check(data.schema === formatFor(result.action, ds), '检测方案格式与版本不符')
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

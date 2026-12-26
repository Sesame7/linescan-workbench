import { check, lineCount, type Bounds, type Dataset, type Options, type Scalar } from './model.ts'
import type { Engine } from './data.ts'
import type { Scale } from './scale.ts'
import {
  atPeak,
  checkedTemplate,
  checkSize,
  describePatch,
  findMatches,
  limitMatches,
  columnSupport,
  covers,
  type Template,
} from './matcher.ts'
import { checkedBox, readWindow, pace, median, type Progress, type WindowData } from './window.ts'

export const matchLimit = 8_000_000
export interface WindowJob {
  settings: Options
  box: Bounds
  channel: Scalar
  spread?: boolean
}
export interface FeatureSpec {
  channel: Scalar
  model: Template
  spread?: boolean
  reverse?: boolean
  /** For a single expected part the box is the nominal footprint. For a
   * population it is the entire measurement region, including the edges. */
  box: Bounds
  local: boolean
  radius: number
  similarity: number
  shift: number | null
  expected: number | null
  height?: { low: number | null; high: number | null }
}
export interface FeatureJob {
  spec: FeatureSpec
  settings: Options
  scale: Scale
}
export interface FoundPart {
  box: Bounds
  col: number
  line: number
  dx?: number
  dy?: number
  distance?: number
  score: number
  height?: number
  coverage?: number
  spatial?: number
  issue?: '偏移超限' | '高度超限' | '高度缺测'
}
const available = (ds: Dataset, channel: Scalar) =>
  check(
    ds.kind !== 'profile' && (channel === 'image' || channel === 'height') && ds.defaults[channel],
    '缺少模板所需通道',
  )
export async function learnFeature(e: Engine, job: WindowJob, progress?: Progress) {
  const { settings, channel } = job
  available(e.active, channel)
  const b = checkedBox(e.active, job.box, 1024 * 1024)
  checkSize(b.right - b.left, b.bottom - b.top)
  return describePatch(
    await readWindow(e, b, channel, settings, { limit: 1024 * 1024, tick: pace(progress) }),
    channel === 'height' && !!job.spread,
  )
}
export function searchArea(ds: Dataset, s: FeatureSpec): Bounds {
  if (!s.local) return s.box
  const { box: b, radius: r } = s
  return {
    left: Math.max(0, b.left - r),
    right: Math.min(ds.cols, b.right + r),
    top: Math.max(0, b.top - r),
    bottom: Math.min(lineCount(ds), b.bottom + r),
  }
}
export function checkedFeature(ds: Dataset, q: FeatureSpec): FeatureSpec {
  check(q && typeof q === 'object', '缺少部件模板')
  const { channel, local, similarity, height } = q
  available(ds, channel)
  const box = checkedBox(ds, q.box, matchLimit),
    model = checkedTemplate(q.model)
  const w = box.right - box.left,
    h = box.bottom - box.top
  check(typeof local === 'boolean', '请选择检索方式')
  check(
    Number.isFinite(similarity) && similarity >= 1 && similarity <= 100,
    '最低相似度应在 1 到 100 之间',
  )
  const s: FeatureSpec = {
    channel,
    box,
    model,
    local,
    similarity,
    radius: 0,
    shift: null,
    expected: null,
  }
  check(q.spread === undefined || typeof q.spread === 'boolean', '高度采样设置无效')
  check(q.reverse === undefined || typeof q.reverse === 'boolean', '模板方向设置无效')
  if (q.spread && (channel === 'height' || height)) s.spread = true
  if (q.reverse) s.reverse = true
  if (local) {
    check(w === model.width && h === model.height, '预定位置的范围应与模板相同')
    const { radius, shift } = q
    check(Number.isSafeInteger(radius) && radius >= 0 && radius <= 512, '搜索半径应为 0 到 512 像素')
    check(
      shift === null || (Number.isFinite(shift) && shift >= 0 && shift <= radius),
      '允许偏移不得大于搜索半径',
    )
    s.radius = radius
    s.shift = shift
  } else {
    check(w >= model.width && h >= model.height, '模板大于检索范围')
    const n = q.expected
    check(
      n === null || (Number.isSafeInteger(n) && n >= 0 && n <= limitMatches),
      '目标数量应为 0 到 ' + limitMatches + ' 的整数',
    )
    s.expected = n
  }
  if (height !== undefined) {
    check(height && ds.defaults.height, '高差检查需要高度数据')
    const { low, high } = height
    check(
      [low, high].every(v => v === null || Number.isFinite(v)),
      '高差限值无效',
    )
    check(low === null || high === null || low <= high, '高差下限不能大于上限')
    s.height = { low, high }
  }
  return s
}

export function featureDescription(s: FeatureSpec) {
  const h = s.height
  return [
    s.local ? '预定位置 ±' + s.radius + ' px' : '区域查找',
    '相似度 ≥ ' + s.similarity + '%',
    s.spread ? '隔列采样' : '',
    s.reverse ? '反向模板' : '',
    s.shift !== null ? '偏移 ≤ ' + s.shift + ' px' : '',
    s.expected !== null ? '数量 ' + s.expected : '',
    h
      ? h.low === null && h.high === null
        ? '中心高差'
        : `高差 ${h.low ?? '−∞'} 至 ${h.high ?? '+∞'}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export const heightUnit = (s: Scale) => (s.z ? 'mm' : '原始单位')
function elevation(a: WindowData, b: Bounds, scale: Scale, support?: Uint8Array) {
  const w = b.right - b.left,
    h = b.bottom - b.top
  const center = [],
    rim = []
  let inner = 0,
    outer = 0,
    near = 0,
    far = 0
  for (let y = 0; y < h; y++) {
    const dy = Math.abs((y + 0.5) / h - 0.5)
    for (let x = 0, i = (b.top - a.box.top + y) * a.width + b.left - a.box.left; x < w; x++, i++) {
      const t = Math.max(Math.abs((x + 0.5) / w - 0.5), dy)
      const v = a.data[i]
      if (t <= 1 / 6) {
        inner++
        if (support) near += support[i]
        if (Number.isFinite(v)) center.push(v)
      } else if (t >= 1 / 3) {
        outer++
        if (support) far += support[i]
        if (Number.isFinite(v)) rim.push(v)
      }
    }
  }
  const coverage = Math.min(center.length / inner, rim.length / outer)
  const spatial = support ? Math.min(near / inner, far / outer) : coverage
  if (!covers(coverage, spatial, 1)) return { coverage, spatial }
  const height = (median(Float64Array.from(center)) - median(Float64Array.from(rim))) * (scale.z ?? 1)
  check(Number.isFinite(height), '中心高差超出数值范围')
  return { coverage, spatial, height }
}
type Outcome = { status: 'ok' | 'over' | 'review' | 'info'; title: string }
export type PartsFound = Awaited<ReturnType<typeof locateFeatures>>
export async function locateFeatures(e: Engine, job: FeatureJob, progress?: Progress) {
  const { settings, scale } = job,
    ds = e.active
  const s = checkedFeature(ds, job.spec),
    box = searchArea(ds, s)
  const tick = pace(progress)
  const a = await readWindow(e, box, s.channel, settings, { limit: matchLimit, tick, from: 0, to: 0.25 })
  const support = s.channel === 'height' && s.spread ? columnSupport(a) : undefined
  const { found, best, alternate, positions, truncated, supported, textured } = await findMatches(
    a,
    s.model,
    s.similarity / 100,
    s.local,
    tick,
    support,
    s.reverse,
  )
  const z =
    s.height && found.length
      ? s.channel === 'height'
        ? a
        : await readWindow(e, box, 'height', settings, { limit: matchLimit, tick, from: 0.85, to: 0.95 })
      : undefined
  const items: FoundPart[] = []
  const zSupport = z && s.spread ? (support ?? columnSupport(z)) : undefined
  for (const [i, p] of found.entries()) {
    if ((i & 15) === 0) await tick(0.95 + (0.04 * i) / found.length)
    const b = atPeak(box, s.model, p)
    const item: FoundPart = {
      box: b,
      col: Math.floor((b.left + b.right) / 2),
      line: Math.floor((b.top + b.bottom) / 2),
      score: p.score,
    }
    if (s.local) {
      item.dx = b.left - s.box.left
      item.dy = b.top - s.box.top
      item.distance = Math.hypot(item.dx, item.dy)
      if (s.shift !== null && item.distance > s.shift) item.issue = '偏移超限'
    }
    if (s.height && z) {
      const { low, high } = s.height
      Object.assign(item, elevation(z, b, scale, zSupport))
      if (item.height === undefined) item.issue ??= '高度缺测'
      else if ((low !== null && item.height < low) || (high !== null && item.height > high))
        item.issue ??= '高度超限'
    }
    items.push(item)
  }
  let nominal = 1,
    nominalSpatial = 1
  if (s.local) {
    let n = 0,
      covered = 0
    for (let y = s.box.top; y < s.box.bottom; y++)
      for (let x = s.box.left; x < s.box.right; x++) {
        const i = (y - box.top) * a.width + x - box.left
        if (Number.isFinite(a.data[i])) n++
        if (support) covered += support[i]
      }
    nominal = n / (s.model.width * s.model.height)
    nominalSpatial = support ? covered / (s.model.width * s.model.height) : nominal
  }
  const ambiguous =
    alternate !== undefined && best !== undefined && best - alternate <= 0.04 + Number.EPSILON
  const expected = s.local ? 1 : s.expected
  const coverage = a.valid / a.data.length
  const spatial = support ? support.reduce((n, k) => n + k, 0) / support.length : coverage
  const incomplete =
    truncated ||
    !textured ||
    coverage < 0.3 ||
    spatial < 0.9 ||
    !covers(nominal, nominalSpatial, 1) ||
    supported < 0.8 * positions
  const bad = items.find(item => item.issue && item.issue !== '高度缺测')
  function grade(): Outcome {
    if (truncated) return { status: 'review', title: '候选过多' }
    if (ambiguous) return { status: 'review', title: '位置不唯一' }
    if (!textured) return { status: 'review', title: supported ? '缺少可辨纹理' : '有效数据不足' }
    if (bad) return { status: 'over', title: bad.issue! }
    if (expected !== null && items.length > expected) return { status: 'over', title: '数量偏多' }
    if (incomplete) return { status: 'review', title: '有效数据不足' }
    if (expected !== null && items.length < expected)
      return { status: 'over', title: s.local ? '未匹配' : '数量不足' }
    if (items.some(i => i.height === undefined && s.height))
      return { status: 'review', title: '高度缺测' }
    if (expected === null) {
      if (!s.height || (s.height.low === null && s.height.high === null))
        return { status: 'info', title: '未设数量' }
      if (!items.length) return { status: 'review', title: '没有可测部件' }
    }
    return { status: 'ok', title: '正常' }
  }
  await tick(1, true)
  return {
    spec: s,
    box,
    items,
    best,
    alternate,
    positions,
    supported,
    textured,
    nominal,
    nominalSpatial,
    ambiguous,
    coverage,
    spatial,
    valid: a.valid,
    total: a.data.length,
    truncated,
    incomplete,
    ...grade(),
  }
}

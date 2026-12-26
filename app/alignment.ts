import type { Engine } from './data.ts'
import { check, lineCount, type Dataset, type Options, type Bounds } from './model.ts'
import { median, pace, checkedBox, type Progress, type Pace } from './window.ts'
import { bandMap, features } from './signals.ts'
import { row, csvBlob } from './csv.ts'
import { recordAt, version } from './model.ts'
export interface AlignmentSpec {
  box: Bounds
  center: number
  radius: number
  windows: number
  tolerance: number | null
}
export interface AlignmentJob {
  spec: AlignmentSpec
  settings: Options
}
export interface Lag {
  start: number
  end: number
  offset: number
  score: number
  margin: number
  coverage: number
  issue: string
}
export interface Alignment {
  spec: AlignmentSpec
  sections: Lag[]
  estimate: number | null
  spread: number | null
  good: number
  reason: string
}
export function defaultAlignment(ds: Dataset): AlignmentSpec {
  const n = lineCount(ds)
  return {
    box: { left: 0, right: ds.cols, top: 0, bottom: n },
    center: 0,
    radius: Math.max(1, Math.min(1280, Math.floor(n / 4))),
    windows: Math.min(7, Math.max(1, Math.round(n / 1600))),
    tolerance: null,
  }
}
export function checkAlignment(ds: Dataset, q: AlignmentSpec) {
  check(ds.defaults.image && ds.defaults.height, '需要灰度与高度通道')
  const box = checkedBox(ds, q.box)
  check(box.bottom - box.top >= 48 && box.right - box.left >= 4, '至少需要 48 行和 4 列')
  const { center, radius, windows, tolerance } = q
  check(Number.isSafeInteger(center) && Math.abs(center) <= 1e6, '起始偏移超出范围')
  check(Number.isInteger(radius) && radius >= 1 && radius <= 8192, '搜索半径应在 1 至 8192 行之间')
  check(
    Number.isInteger(windows) && windows >= 1 && windows <= 15 && windows * 48 <= box.bottom - box.top,
    '每个窗口至少需要 48 行，最多 15 个窗口',
  )
  check(
    tolerance === null || (Number.isSafeInteger(tolerance) && tolerance >= 0),
    '允许误差应为非负整数',
  )
  return { box, center, radius, windows, tolerance }
}

function correlate(a: Float32Array, b: Float32Array, bands: number, lag: number, step: number) {
  const delta = lag * bands
  let aa = 0,
    bb = 0,
    ab = 0,
    valid = 0,
    possible = 0
  for (let i = 0; i < a.length; i += bands * step) {
    for (let j = i; j < i + bands; j++) {
      const x = a[j],
        y = b[j + delta]
      if (!Number.isFinite(x)) continue
      possible++
      if (!Number.isFinite(y)) continue
      aa += x * x
      bb += y * y
      ab += x * y
      valid++
    }
  }
  const coverage = possible ? valid / possible : 0
  const score =
    coverage < 0.55 || valid < 24 || aa < 1e-5 * valid || bb < 1e-5 * valid
      ? -1
      : ab / Math.sqrt(aa * bb)
  return { score, coverage }
}
async function estimate(
  engine: Engine,
  settings: Options,
  spec: AlignmentSpec,
  start: number,
  end: number,
  tick: Pace,
) {
  const {
    center,
    radius,
    box: { left, right },
  } = spec
  const width = end - start,
    bands = Math.max(2, Math.min(Math.floor((right - left) / 4), 72))
  const gray = await bandMap(engine, settings, 'image', start, width, left, right, bands, tick, 0, 0.23)
  const z = await bandMap(
    engine,
    settings,
    'height',
    start + center - radius,
    width + 2 * radius,
    left,
    right,
    bands,
    tick,
    0.23,
    0.6,
  )
  const stride = Math.max(1, Math.min(Math.floor(width / 48), Math.ceil(radius / 256)))
  const blur = Math.max(1, Math.min(Math.round(width / 180), Math.max(2, Math.ceil(stride * 1.25))))
  const a = features(gray, blur, false),
    b = features(z, blur, true)
  const scores = new Float64Array(2 * radius + 1).fill(-Infinity)
  let best = -1,
    at = radius,
    coverage = 0
  const test = (j: number, step: number) => {
    const c = correlate(a, b, bands, j, step)
    scores[j] = c.score
    if (c.score > best) {
      best = c.score
      at = j
      coverage = c.coverage
    }
  }
  for (let j = 0; j <= 2 * radius; j += stride) {
    test(j, stride)
    if (((j / stride) & 15) === 15) await tick(0.62 + (0.24 * j) / (2 * radius))
  }
  if ((2 * radius) % stride) test(2 * radius, stride)
  const coarse = at
  if (stride > 1) {
    best = -1
    for (let j = Math.max(0, coarse - stride * 2); j <= Math.min(2 * radius, coarse + stride * 2); j++) {
      test(j, Math.max(1, Math.floor(stride / 3)))
      if ((j & 3) === 0) await tick(0.9)
    }
  }
  let next = -1
  for (let j = 0; j < scores.length; j++)
    if (Math.abs(j - at) > Math.max(2, blur * 2)) next = Math.max(next, scores[j])
  const margin = next === -1 ? best : best - next
  const tie = scores.some((score, i) => i !== at && score >= best - 1e-8)
  const issue =
    best === -1
      ? '有效共同特征不足'
      : best < 0.14
        ? '相关偏低'
        : tie || margin < 0.025 || margin < 0.12 * best
          ? '存在相似位置'
          : at === 0 || at === 2 * radius
            ? '触及搜索边界'
            : ''
  return { start, end, offset: at + center - radius, score: best, coverage, margin, issue }
}
export async function alignChannels(
  engine: Engine,
  job: AlignmentJob,
  progress?: Progress,
): Promise<Alignment> {
  const spec = checkAlignment(engine.active, job.spec),
    { windows, box } = spec
  const tick = pace(progress)
  const sections: Lag[] = []
  const n = box.bottom - box.top
  const width = Math.min(9600, Math.floor(n / windows))
  for (let i = 0; i < windows; i++) {
    const start = box.top + Math.floor((n * (i + 0.5)) / windows - width * 0.5)
    const part = await estimate(engine, job.settings, spec, start, start + width, (v, f) =>
      tick((i + v) / windows, f),
    )
    sections.push(part)
    await tick((i + 1) / windows, true)
  }
  const positions = sections.filter(s => !s.issue).map(s => s.offset)
  const good = positions.length
  const estimateLines = good ? Math.round(median(Float64Array.from(positions))) : null
  const spread = good ? Math.max(...positions) - Math.min(...positions) : null
  const reason =
    good < (windows === 1 ? 1 : Math.max(2, Math.ceil(windows / 2)))
      ? '可信窗口不足'
      : spread !== null && spread > Math.max(2, Math.ceil(spec.radius / 256))
        ? '局部偏移不一致'
        : ''
  return { spec, sections, estimate: estimateLines, spread, good, reason }
}

export function alignmentStatus(r: Alignment, target: number) {
  const ok = r.sections.filter(s => !s.issue)
  const { tolerance } = r.spec
  const outside = ok.filter(s => tolerance !== null && Math.abs(s.offset - target) > tolerance)
  const limited = tolerance !== null
  const insufficient =
    r.good < Math.min(r.sections.length, Math.max(2, Math.ceil(r.sections.length / 2)))
  const verdict = insufficient
    ? '需复核'
    : outside.length
      ? '超限'
      : r.reason
        ? '需复核'
        : limited
          ? '正常'
          : '未设限'
  return { outside, verdict, limited, ok }
}
export function alignmentCSV(ds: Dataset, r: Alignment, settings: Options) {
  const { box, center, radius, tolerance } = r.spec
  const { offset: target, floor, ceiling, missing } = settings
  const { outside, verdict } = alignmentStatus(r, target)
  const lines = [
    row([
      'first_line',
      'last_line',
      'first_col',
      'last_col',
      'first_frame',
      'first_row',
      'offset_lines',
      'score',
      'margin',
      'coverage',
      'issue',
      'target',
      'tolerance',
      'outside',
      'estimate',
      'spread',
      'accepted',
      'status',
      'reason',
      'search_center',
      'radius',
      'missing_value',
      'minimum',
      'maximum',
      'workbench_version',
    ]),
  ]
  for (const v of r.sections) {
    const { frame, row: line } = recordAt(ds, v.start)
    lines.push(
      row([
        v.start,
        v.end - 1,
        box.left,
        box.right - 1,
        frame,
        line,
        v.score === -1 ? null : v.offset,
        v.score === -1 ? null : v.score,
        v.score === -1 ? null : v.margin,
        v.coverage,
        v.issue,
        target,
        tolerance,
        v.issue || tolerance === null ? null : Number(outside.includes(v)),
        r.estimate,
        r.spread,
        r.good,
        verdict,
        r.reason,
        center,
        radius,
        missing,
        floor,
        ceiling,
        version,
      ]),
    )
  }
  return csvBlob(lines)
}

import { check, type Location, type Scalar, type Bounds, type Dataset, type Options } from './model.ts'
import type { Scale } from './scale.ts'
import type { Engine } from './data.ts'
import { checkedBox, readWindow, pace, median, type Pace, type Progress } from './window.ts'
import { checkedPeer, compare, type Peer, type Match } from './compare.ts'
import { profileBase, trendBase } from './background.ts'

export const references = {
  profile: '逐列中位',
  row: '逐行中位',
  plane: '拟合趋势面',
  fixed: '固定值',
  peer: '参考件',
}
export const signs = { both: '双向', positive: '正偏差', negative: '负偏差' }
export interface SurfaceSpec {
  box: Bounds
  channel: Scalar
  baseline: keyof typeof references
  level?: number
  peer?: Peer
  sign: keyof typeof signs
  tolerance: number | null
  minimum: number
  minValid: number
}
export interface SurfaceJob {
  spec: SurfaceSpec
  settings: Options
  scale: Scale
}
export interface Spot extends Location {
  box: Bounds
  count: number
  mean: number
  peak: number
}
export interface Surface {
  spec: SurfaceSpec
  match?: Match
  unit: string
  pixelArea?: number
  valid: number
  total: number
  missingLines: number
  inputValid: number
  firstMissing?: Location
  threshold: number
  min: number
  max: number
  mean: number
  rms: number
  spots: Spot[]
  count: number
  flagged: number
  small: number
  delta: Float64Array
  mask: Uint8Array
}
export const surfaceLimit = 8_000_000
export const surfaceUnit = (channel: Scalar, s: Scale) =>
  channel === 'image' ? '灰度' : s.z ? 'mm' : '原始单位'
export const defaultSurface = (): Pick<
  SurfaceSpec,
  'baseline' | 'sign' | 'tolerance' | 'minimum' | 'minValid'
> => ({
  baseline: 'profile',
  sign: 'both',
  tolerance: null,
  minimum: 5,
  minValid: 95,
})
export function checkedSurface(ds: Dataset, q: SurfaceSpec): SurfaceSpec {
  check(
    q && typeof q === 'object' && ds.kind !== 'points' && ds.kind !== 'profile',
    '当前数据不支持表面检测',
  )
  const { channel, baseline, sign, tolerance, minimum, minValid } = q
  check((channel === 'image' || channel === 'height') && ds.defaults[channel], '缺少所需通道')
  check(
    typeof baseline === 'string' &&
      Object.hasOwn(references, baseline) &&
      typeof sign === 'string' &&
      Object.hasOwn(signs, sign),
    '无效的偏差类型',
  )
  const box = checkedBox(ds, q.box, surfaceLimit)
  check(Number.isSafeInteger(minimum) && minimum > 0 && minimum <= surfaceLimit, '最小面积应为正整数')
  check(Number.isFinite(minValid) && minValid >= 0 && minValid <= 100, '最低有效率应在 0 到 100 之间')
  check(tolerance === null || (Number.isFinite(tolerance) && tolerance >= 0), '偏差限不能为负')
  const spec: SurfaceSpec = { box, channel, baseline, sign, tolerance, minimum, minValid }
  if (baseline === 'fixed') {
    check(Number.isFinite(q.level), '请输入基准值')
    spec.level = q.level
  }
  if (baseline === 'peer') spec.peer = checkedPeer(q.peer!)
  return spec
}

const byPeak = (a: Spot, b: Spot) =>
  Math.abs(b.peak) - Math.abs(a.peak) || b.count - a.count || a.line - b.line || a.col - b.col
const storedSpots = 1000
/** Same-sign eight-connected components. Invalid samples are barriers.
 * 1/2 are pending signs, 3/4 visited, 0 unselected. Retain the entire mask,
 * including when the ranked inspection list reaches its fixed storage cap. */
async function components(
  delta: Float64Array,
  spec: SurfaceSpec,
  threshold: number,
  epsilon: number,
  tick: Pace,
) {
  const {
    box: { left, right, top, bottom },
    minimum,
    sign,
  } = spec
  const w = right - left,
    h = bottom - top,
    n = delta.length
  const mask = new Uint8Array(n)
  const spots: Spot[] = []
  let count = 0,
    flagged = 0,
    small = 0,
    selected = 0
  for (let k = 0; k < n; k++) {
    const v = delta[k]
    if (sign !== 'negative' && v > threshold + epsilon) mask[k] = 1
    if (sign !== 'positive' && v < -threshold - epsilon) mask[k] = 2
    if (mask[k]) selected++
  }
  const queue = new Uint32Array(selected)
  for (let k = 0; k < n && selected; k++) {
    if ((k & 65535) === 0) await tick(0.75 + (0.24 * k) / n)
    const tag = mask[k]
    if (tag !== 1 && tag !== 2) continue
    const positive = tag === 1
    let from = 0,
      stop = 1,
      x0 = w,
      x1 = -1,
      y0 = h,
      y1 = -1,
      peak = delta[k],
      at = k,
      mean = 0
    queue[0] = k
    mask[k] += 2
    while (from < stop) {
      const index = queue[from++],
        row = Math.floor(index / w),
        col = index - row * w
      if ((from & 65535) === 0) await tick(0.75 + (0.24 * k) / n)
      const value = delta[index]
      if (positive ? value > peak : value < peak) {
        peak = value
        at = index
      }
      mean += (value - mean) / from
      x0 = Math.min(x0, col)
      x1 = Math.max(x1, col)
      y0 = Math.min(y0, row)
      y1 = Math.max(y1, row)
      for (let j = Math.max(0, row - 1); j <= Math.min(row + 1, h - 1); j++) {
        const end = j * w + Math.min(w - 1, col + 1)
        for (let i = j * w + Math.max(0, col - 1); i <= end; i++) {
          if (mask[i] !== tag) continue
          mask[i] += 2
          queue[stop++] = i
        }
      }
    }
    if (stop < minimum) {
      small += stop
      for (let i = 0; i < stop; i++) mask[queue[i]] = 0
      continue
    }
    count++
    flagged += stop
    const spot = {
      box: { left: left + x0, right: left + x1 + 1, top: top + y0, bottom: top + y1 + 1 },
      count: stop,
      peak,
      col: left + (at % w),
      line: top + Math.floor(at / w),
      mean,
    }
    spots.push(spot)
    if (spots.length >= storedSpots * 2) {
      spots.sort(byPeak)
      spots.length = storedSpots
    }
  }
  spots.sort(byPeak)
  if (spots.length > storedSpots) spots.length = storedSpots
  return { spots, mask, count, flagged, small }
}

export function surfaceStatus(s: Surface) {
  const incomplete = !s.valid || s.valid * 100 < s.spec.minValid * s.total
  const limited = s.spec.tolerance !== null
  const rejected = limited && s.count > 0
  const title = rejected
    ? '超限'
    : incomplete
      ? '测量不完整'
      : !limited
        ? s.count
          ? '有候选'
          : '未设限'
        : '正常'
  return { title, rejected, incomplete, limited }
}
export async function inspectSurface(
  engine: Engine,
  { settings, spec: q, scale }: SurfaceJob,
  progress?: Progress,
): Promise<Surface> {
  const ds = engine.active,
    spec = checkedSurface(ds, q)
  const { box, channel, baseline } = spec
  const unit = surfaceUnit(channel, scale)
  const mul = channel === 'height' ? (scale.z ?? 1) : 1
  const pixelArea =
    scale.column && scale.pitch && !(channel === 'height' && (ds.paired || ds.axis))
      ? scale.column * scale.pitch
      : undefined
  const tick = pace(progress)
  const a = await readWindow(engine, box, channel, settings, {
    limit: surfaceLimit,
    coordinates: baseline === 'plane',
    tick,
    from: 0,
    to: 0.24,
  })
  const { width, data: delta } = a,
    total = delta.length
  let base: (col: number, row: number) => number, match: Match | undefined
  if (baseline === 'peer') {
    const ref = await compare(engine, channel, settings, a, spec.peer!, tick)
    base = ref.base
    match = ref.match
  } else if (baseline === 'fixed') base = () => spec.level! / mul
  else if (baseline === 'plane') base = await trendBase(a, tick)
  else base = await profileBase(a, baseline === 'row', tick)
  const abs = spec.tolerance === null ? new Float64Array(a.valid) : undefined
  let valid = 0,
    min = Infinity,
    max = -Infinity,
    mean = 0,
    squares = 0,
    mag = 0,
    firstMissing: Location | undefined
  for (let k = 0; k < total; k++) {
    if ((k & 65535) === 0) await tick(0.62 + (0.11 * k) / total)
    const col = k % width,
      row = Math.floor(k / width)
    const v = delta[k],
      z = base(col, row)
    if (!Number.isFinite(z) || !Number.isFinite(v)) {
      delta[k] = NaN
      firstMissing ??= { col: box.left + col, line: box.top + row }
      continue
    }
    const d = (v - z) * mul
    check(Number.isFinite(d), '偏差超出数值范围')
    if (abs) abs[valid] = Math.abs(d)
    delta[k] = d
    valid++
    mag = Math.max(mag, Math.abs(v), Math.abs(z))
    min = Math.min(min, d)
    max = Math.max(max, d)
    mean += (d - mean) / valid
    squares += d * d
  }
  check(Number.isFinite(squares) && Number.isFinite(mean), '统计量超出数值范围')
  const epsilon = Number.EPSILON * 128 * mag * mul
  const threshold = spec.tolerance ?? (valid ? (6 * median(abs!, valid)) / 0.67448975 : NaN)
  const parts = await components(delta, spec, threshold, epsilon, tick)
  await tick(1, true)
  return {
    spec,
    unit,
    match,
    pixelArea,
    total,
    valid,
    inputValid: a.valid,
    missingLines: a.missingLines,
    firstMissing,
    threshold,
    min: valid ? min : NaN,
    max: valid ? max : NaN,
    mean: valid ? mean : NaN,
    rms: Math.sqrt(squares / valid),
    delta,
    ...parts,
  }
}

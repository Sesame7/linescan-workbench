import { type Bounds, type Dataset, type Options, check } from './model.ts'
import type { Engine } from './data.ts'
import { median, pace, readWindow, type WindowData, type Progress, areaSize } from './window.ts'
import { longitudinal } from './line-fit.ts'
import { axisMap, checkedCalibration, type LaserCalibration } from './laser-axis.ts'

export interface LaserSpec {
  roi: Bounds // frame-local, half open
  frame: number | null
  vertical: boolean
  level: number | null
  minWidth: number
  maxWidth: number
  minValid: number
  zero: number
  depth: number | null // signed mm per pixel of line displacement
  transverse: number | null
  travel: number | null
  calibration?: LaserCalibration
  extend?: true
}
export interface LaserJob {
  spec: LaserSpec
  settings: Options
}
export const maxFramePixels = 16_000_000
export const maxLaserSamples = 4_000_000
export const reasons = [
  '有效',
  '缺帧',
  '无亮线',
  '多条亮线',
  '边界截断',
  '宽度异常',
  '采样不足',
  '无标定',
  '饱和',
  '超标定范围',
]
export const laserPossible = (ds: Dataset) =>
  !!(
    ds.defaults.image &&
    !ds.streamLines &&
    !ds.recording &&
    !ds.cut?.laser &&
    !ds.cut?.motion &&
    ds.kind !== 'profile' &&
    ds.rows >= 3 &&
    ds.cols >= 3
  )
export function defaultLaser(ds: Dataset): LaserSpec {
  return {
    roi: { left: 0, top: 0, right: ds.cols, bottom: ds.rows },
    frame: null,
    vertical: false,
    level: null,
    minWidth: 1,
    maxWidth: 48,
    minValid: 70,
    zero: 0,
    depth: null,
    transverse: null,
    travel: null,
  }
}
export const frameBox = (ds: Dataset, frame: number, b: Bounds) => {
  const dy = (frame - ds.first) * ds.rows
  return { ...b, top: b.top + dy, bottom: b.bottom + dy }
}
export function laserLayout(ds: Dataset, s: LaserSpec) {
  const { left, right, top, bottom } = s.roi
  const first = s.frame ?? ds.first,
    last = s.frame ?? ds.last
  const start = s.vertical ? top : left,
    count = s.vertical ? bottom - top : right - left
  return { first, last, start, count, samples: count * (last - first + 1) }
}
export function checkedLaser(ds: Dataset, s: LaserSpec): LaserSpec {
  check(laserPossible(ds), '需要按帧组织的灰度或彩色图像')
  check(s && typeof s === 'object' && s.roi, '缺少激光线参数')
  const { left, right, top, bottom } = s.roi
  const { frame, vertical, level, minWidth, maxWidth, minValid, zero, depth, travel, transverse } = s
  check(
    [left, right, top, bottom].every(Number.isSafeInteger) &&
      left >= 0 &&
      top >= 0 &&
      right <= ds.cols &&
      bottom <= ds.rows &&
      right - left >= 3 &&
      bottom - top >= 3,
    '帧内选区应至少为 3 × 3 像素',
  )
  check(
    frame === null || (Number.isSafeInteger(frame) && frame >= ds.first && frame <= ds.last),
    '帧号超出当前数据',
  )
  check(
    typeof vertical === 'boolean' && (level === null || Number.isFinite(level)),
    '激光线方向或阈值无效',
  )
  check(
    Number.isSafeInteger(minWidth) &&
      Number.isSafeInteger(maxWidth) &&
      minWidth > 0 &&
      minWidth <= maxWidth &&
      maxWidth <= 65535,
    '光条宽度应为 1 到 65535 之间的整数',
  )
  check(Number.isFinite(minValid) && minValid >= 0 && minValid <= 100, '最低有效率应在 0 到 100% 之间')
  check(Number.isFinite(zero) && Math.abs(zero) <= 1e9, '零位超出范围')
  check(
    [travel, transverse].every(v => v === null || (Number.isFinite(v) && v > 0 && v <= 1e9)) &&
      (depth === null || (Number.isFinite(depth) && Math.abs(depth) > 0 && Math.abs(depth) <= 1e9)),
    '标定比例无效',
  )
  const { first, last, samples } = laserLayout(ds, s)
  const calibrated = s.calibration !== undefined
  check(s.extend === undefined || (calibrated && s.extend === true), '外推设置无效')
  if (calibrated) {
    check(zero === 0 && depth === null, '两平面标定和固定比例不能叠加')
    check(ds.linearGray && !ds.cut, '两平面标定需要原始正向单通道灰度帧')
  }
  check(
    areaSize(s.roi) <= maxFramePixels && samples <= maxLaserSamples && last - first < 50000,
    '提取范围过大，请缩小帧内选区或帧数',
  )
  return {
    roi: { left, top, right, bottom },
    frame,
    vertical,
    level,
    minWidth,
    maxWidth,
    minValid,
    zero,
    depth,
    transverse,
    travel,
    ...(calibrated && { calibration: checkedCalibration(ds, s, s.calibration!) }),
    ...(s.extend && { extend: s.extend }),
  }
}

export function laserDescription(s: LaserSpec) {
  return [
    s.vertical ? '逐行' : '逐列',
    s.frame === null ? '全部帧' : '帧 ' + s.frame,
    '阈值 ' + (s.level ?? '自动'),
    '宽度 ' + s.minWidth + ' – ' + s.maxWidth + ' px',
    '每帧有效率 ≥ ' + s.minValid + '%',
    ...(s.calibration ? ['两平面标定' + (s.extend ? ' · 允许外推' : '')] : []),
  ].join(' · ')
}
export interface LaserFrame {
  frame: number
  level?: number
  valid: number
  ambiguous: number
  clipped: number
  saturated: number
  uncalibrated: number
  outside: number
  center?: number
  angle?: number
  rms?: number
  width?: number
}
export interface LaserResult {
  spec: LaserSpec
  frames: LaserFrame[]
  positions: Float64Array
  flags: Uint8Array
  widths: Uint16Array
  peaks: Float64Array
  valid: number
  total: number
  worst: number
  review: number
  saturated: number
}
// A robust frame-wide background plus a floor relative to the visible signal.
// No automatic bridging: two separate light lobes may be different surfaces.
export function autoLevel(data: Float64Array) {
  const sample = new Float64Array(Math.min(data.length, 65536))
  let max = -Infinity,
    n = 0,
    total = 0
  for (const v of data)
    if (Number.isFinite(v)) {
      max = Math.max(max, v)
      total++
    }
  if (!total) return NaN
  for (let i = 0, seen = 0; i < data.length && n < sample.length; i++)
    if (Number.isFinite(data[i])) {
      if (seen++ >= Math.floor((n * total) / sample.length)) sample[n++] = data[i]
    }
  const values = sample.subarray(0, n)
  const bg = median(values)
  for (let i = 0; i < n; i++) values[i] = Math.abs(values[i] - bg)
  return bg + Math.max(8.8956 * median(values), 0.1 * (max - bg))
}

export function allocateLaser(s: LaserSpec, n: number): LaserResult {
  return {
    spec: s,
    frames: [],
    positions: new Float64Array(n).fill(NaN),
    flags: new Uint8Array(n).fill(1),
    widths: new Uint16Array(n),
    peaks: new Float64Array(n).fill(NaN),
    valid: 0,
    total: n,
    worst: 0,
    review: 0,
    saturated: 0,
  }
}

/** A centre is an intensity-weighted moment above threshold within a
 * single connected run. Border and missing neighbours invalidate the lobe. */
export function traceFrame(out: LaserResult, a: WindowData, frame: number, white?: number) {
  const { vertical, level, minWidth, maxWidth, roi } = out.spec
  const { width: w, height: h, data } = a
  const count = vertical ? h : w,
    span = vertical ? w : h
  const stride = vertical ? 1 : w,
    step = vertical ? w : 1
  const start = vertical ? roi.left : roi.top
  const k = out.frames.length * count
  const threshold = level ?? autoLevel(data)
  check(!a.valid || Number.isFinite(threshold), '光条阈值超出数值范围')
  const f: LaserFrame = {
    frame,
    valid: 0,
    clipped: 0,
    ambiguous: 0,
    saturated: 0,
    uncalibrated: 0,
    outside: 0,
  }
  const c = out.spec.calibration,
    map = c && axisMap(c.axis)
  const saturation = c?.saturation ?? white
  if (Number.isFinite(threshold)) f.level = threshold
  out.frames.push(f)
  if (!a.valid) {
    if (a.missingLines < a.height) out.flags.fill(6, k, k + count)
    return f
  }
  let sumWidth = 0
  for (let i = 0; i < count; i++) {
    const j = k + i,
      base = step * i
    let best = 0,
      second = 0,
      pos = 0,
      length = 0,
      peak = -Infinity,
      clipped = false,
      missing = false
    for (let t = 0; t < span; ) {
      const v = data[base + t * stride]
      if (!(v > threshold)) {
        if (!Number.isFinite(v)) missing = true
        t++
        continue
      }
      const from = t
      let mass = 0,
        moment = 0,
        top = -Infinity
      while (t < span) {
        const u = data[base + t * stride]
        if (!(u > threshold)) break
        mass += u - threshold
        moment += (t - from) * (u - threshold)
        top = Math.max(top, u)
        t++
      }
      if (mass > best) {
        second = best
        best = mass
        pos = from + moment / mass
        length = t - from
        peak = top
        clipped =
          !from ||
          t === span ||
          !Number.isFinite(data[base + (from - 1) * stride]) ||
          !Number.isFinite(data[base + t * stride])
      } else second = Math.max(second, mass)
    }
    if (!best) {
      out.flags[j] = missing ? 6 : 2
      continue
    }
    check(Number.isFinite(best) && Number.isFinite(pos), '光条强度超出数值范围')
    out.peaks[j] = peak
    if (length <= 65535) out.widths[j] = length
    if (second >= best * 0.55) {
      out.flags[j] = 3
      f.ambiguous++
      continue
    }
    if (clipped) {
      out.flags[j] = 4
      f.clipped++
      continue
    }
    if (length < minWidth || length > maxWidth) {
      out.flags[j] = 5
      continue
    }
    if (saturation !== undefined && peak >= saturation * (1 - 1e-12)) {
      f.saturated++
      if (map) {
        out.flags[j] = 8
        continue
      }
    }
    if (map && !map.contains(i, start + pos)) {
      if (!Number.isFinite(map.pixels[2 * i])) {
        out.flags[j] = 7
        f.uncalibrated++
        continue
      }
      f.outside++
      if (!out.spec.extend) {
        out.flags[j] = 9
        continue
      }
    }
    out.flags[j] = 0
    f.valid++
    sumWidth += length
    out.positions[j] = start + pos
  }
  if (f.valid) {
    f.width = sumWidth / f.valid
    const p = out.positions.subarray(k, k + count)
    const fit = longitudinal(p, () => true)
    if (Number.isFinite(fit.slope)) {
      f.center = fit.intercept + (fit.slope * (count - 1)) / 2
      f.angle = (Math.atan(fit.slope) * 180) / Math.PI
      let error = 0
      for (const v of fit.residuals) if (Number.isFinite(v)) error += v * v
      f.rms = Math.sqrt(error / f.valid)
    }
  }
  out.saturated += f.saturated
  out.valid += f.valid
  return f
}
export const laserReview = (f: LaserFrame, s: LaserSpec, n: number) =>
  f.valid < 3 ||
  100 * f.valid < s.minValid * n ||
  f.saturated > (f.valid + (s.calibration ? f.saturated : 0)) * 0.1 ||
  !!(s.extend && f.outside)
export async function traceLaser(e: Engine, job: LaserJob, progress?: Progress, standard = false) {
  const ds = e.active
  const s = checkedLaser(ds, job.spec)
  const { first, last, count, samples } = laserLayout(ds, s)
  const out = allocateLaser(s, samples)
  const tick = pace(progress)
  const total = last - first + 1
  for (let frame = first; frame <= last; frame++) {
    const i = frame - first
    await tick(i / total)
    const box = frameBox(ds, frame, s.roi)
    const a = await readWindow(e, box, 'image', job.settings, {
      limit: maxFramePixels,
      mono: standard || !!s.calibration,
      tick,
      from: i / total,
      to: (i + 0.65) / total,
    })
    const f = traceFrame(out, a, frame, ds.imageWhite)
    if (laserReview(f, s, count)) out.review++
    const worst = out.frames[out.worst]
    const priority = Number(laserReview(f, s, count)) - Number(laserReview(worst, s, count))
    if (
      priority > 0 ||
      (priority === 0 &&
        (f.valid < worst.valid ||
          (f.valid === worst.valid && f.saturated + f.outside > worst.saturated + worst.outside)))
    )
      out.worst = i
  }
  await tick(1, true)
  return out
}

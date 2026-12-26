import { convex, pointHull, type Axis } from './hull.ts'
import type { XY } from './view.ts'
import { check } from './model.ts'

/** Width of the thinnest parallel strip containing the sample centres.
 * At a minimum, one support line contains a hull edge. Its opposite
 * support moves monotonically around a CCW hull, including parallel ties.
 * Normals point towards increasing ordinate (towards +x when vertical). */
function strip(x: Axis, y: Axis, h: Uint32Array) {
  const n = h.length
  check(n >= 2, '直线度测点重合')
  let first = 0,
    last = 0,
    opposite = 1,
    nx = 0,
    ny = 0,
    minimum = Infinity
  for (let k = 0; k < n; k++) {
    const a = h[k],
      b = h[(k + 1) % n]
    const x0 = x(a),
      y0 = y(a)
    const dx = x(b) - x0,
      dy = y(b) - y0
    const norm = Math.hypot(dx, dy)
    const area = (j: number) => dx * (y(h[j % n]) - y0) - dy * (x(h[j % n]) - x0)
    opposite = Math.max(k + 1, opposite)
    while (opposite + 1 < k + n && area(opposite + 1) >= area(opposite)) opposite++
    const distance = n === 2 ? 0 : Math.abs(area(opposite)) / norm
    const sign = dx < 0 || (!dx && dy > 0) ? -1 : 1
    const tie =
      Number.isFinite(minimum) &&
      Math.abs(distance - minimum) <= Number.EPSILON * 16 * Math.max(minimum, distance)
    if (tie ? Math.abs(dy / norm) < Math.abs(nx) : distance < minimum) {
      minimum = distance
      first = a
      last = b
      nx = (-sign * dy) / norm
      ny = (sign * dx) / norm
    }
  }
  check(Number.isFinite(minimum), '直线度超出计算范围')
  const x0 = x(first),
    y0 = y(first)
  const project = (i: number) => nx * (x(i) - x0) + ny * (y(i) - y0)
  let lo = 0,
    hi = 0,
    lower = first,
    upper = first,
    extent = 0
  for (const i of h) {
    const value = project(i)
    if (value < lo) {
      lo = value
      lower = i
    }
    if (value > hi) {
      hi = value
      upper = i
    }
    extent = Math.max(extent, Math.abs(nx * (x(i) - x0)), Math.abs(ny * (y(i) - y0)))
  }
  const flat = n === 2 || hi - lo <= Number.EPSILON * 32 * extent
  const width = flat ? 0 : hi - lo,
    mid = (hi + lo) / 2
  const angle = (Math.atan2(-nx, ny) * 180) / Math.PI
  check(Number.isFinite(width) && Number.isFinite(mid), '直线度超出计算范围')
  return { x0, y0, nx, ny, mid, width, angle, lower, upper, first, last }
}

export type Band = ReturnType<typeof strip>
export function minimumBand(points: XY[]) {
  return strip(
    i => points[i].x,
    i => points[i].y,
    pointHull(points),
  )
}

export interface LineFit {
  residuals: Float64Array
  slope: number
  intercept: number
  zone?: Band
}
/** Orthogonal departures from a minimum-width strip. Preserve the original
 * scan-line spacing across missing samples. Never fit the screen decimation. */
export function zoneFit(raw: Float64Array, include: (i: number) => boolean, pitch: number): LineFit {
  check(Number.isFinite(pitch) && pitch > 0, '最小区域法需要标定行距')
  const residuals = new Float64Array(raw.length).fill(NaN)
  const ids = new Uint32Array(raw.length)
  let count = 0
  for (let i = 0; i < raw.length; i++) if (Number.isFinite(raw[i]) && include(i)) ids[count++] = i
  if (count < 3) return { residuals, slope: NaN, intercept: NaN }
  const x = (i: number) => i * pitch,
    y = (i: number) => raw[i]
  const band = strip(x, y, convex(x, y, ids.subarray(0, count), true))
  const { x0, y0, nx, ny, mid, width } = band
  let min = Infinity,
    max = -Infinity
  for (let k = 0; k < count; k++) {
    const i = ids[k]
    residuals[i] = width ? nx * (x(i) - x0) + ny * (y(i) - y0) - mid : 0
    if (residuals[i] < min) {
      min = residuals[i]
      band.lower = i
    }
    if (residuals[i] > max) {
      max = residuals[i]
      band.upper = i
    }
  }
  const slope = ny ? (-pitch * nx) / ny : NaN
  const intercept = ny ? y0 + (mid + nx * x0) / ny : NaN
  return { residuals, slope, intercept, zone: band }
}

import { check } from './model.ts'
import { fitCircle } from './geometry.ts'

export interface Footprint {
  cx: number
  cy: number
  length: number
  width: number
  angle: number
  area: number
  circle?: { x: number; y: number; diameter: number; rms: number }
}
export interface Part extends Footprint {
  id: number
  count: number
  low: number
  high: number
  mean: number
  /** Signed departure furthest from the reference, or the full Z extent without one. */
  height: number
  /** Signed excursion after removing the outer 5%, or a span trimmed at both ends. */
  trimmedHeight?: number
  peak: number
  source?: { first: number; last: number; left: number; right: number; edge: boolean }
}
function turn(p: Float64Array, i: number, j: number, k: number) {
  const a = 3 * i,
    b = 3 * j,
    c = 3 * k
  return (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])
}
function convex(p: Float64Array, ids: Uint32Array) {
  ids.sort((i, j) => p[3 * i] - p[3 * j] || p[3 * i + 1] - p[3 * j + 1])
  const h = new Uint32Array(2 * ids.length)
  let n = 0
  for (let i = 0; i < ids.length; i++) {
    const k = ids[i]
    if (i && p[3 * k] === p[3 * ids[i - 1]] && p[3 * k + 1] === p[3 * ids[i - 1] + 1]) continue
    while (n > 1 && turn(p, h[n - 2], h[n - 1], k) <= 0) n--
    h[n++] = k
  }
  if (n < 2) return h.subarray(0, n)
  const half = n
  for (let i = ids.length - 2; i >= 0; i--) {
    const k = ids[i]
    if (p[3 * k] === p[3 * ids[i + 1]] && p[3 * k + 1] === p[3 * ids[i + 1] + 1]) continue
    while (n > half && turn(p, h[n - 2], h[n - 1], k) <= 0) n--
    h[n++] = k
  }
  return h.subarray(0, n - 1)
}
/** Minimum-area enclosing rectangle of the actual projected sample centers. The four support
 * indices rotate along the convex hull, even for a dense circular rim. No assumed pixel padding. */
export function footprint(p: Float64Array, ids: Uint32Array): Footprint {
  check(ids.length, '空区域没有尺寸')
  const h = convex(p, ids),
    n = h.length
  const ox = p[3 * h[0]],
    oy = p[3 * h[0] + 1]
  if (n === 1) return { cx: ox, cy: oy, length: 0, width: 0, angle: 0, area: 0 }
  let best = Infinity,
    bestAngle = Infinity,
    area = 0
  let rect: Footprint | undefined
  const idx = [0, 0, 0, 0]
  for (let k = 0; k < n; k++) {
    const a = 3 * h[k],
      b = 3 * h[(k + 1) % n]
    const x = p[b] - p[a],
      y = p[b + 1] - p[a + 1],
      len = Math.hypot(x, y)
    if (!len) continue
    area += (p[a] - ox) * (p[b + 1] - oy) - (p[b] - ox) * (p[a + 1] - oy)
    const u = x / len,
      v = y / len
    const support = (axis: number, dx: number, dy: number) => {
      const dot = (i: number) => dx * (p[h[i] * 3] - ox) + dy * (p[h[i] * 3 + 1] - oy)
      let j = idx[axis]
      if (!k) {
        for (let t = 1; t < n; t++) if (dot(t) > dot(j)) j = t
      } else {
        for (let t = 0; t < n; t++) {
          const next = (j + 1) % n
          if (dot(next) <= dot(j)) break
          j = next
        }
      }
      idx[axis] = j
      return dot(j)
    }
    const right = support(0, u, v),
      left = -support(1, -u, -v)
    const top = support(2, -v, u),
      bottom = -support(3, v, -u)
    const w = Math.max(0, right - left),
      hgt = Math.max(0, top - bottom),
      value = w * hgt
    const angle = (((Math.atan2(v, u) * 180) / Math.PI + (w >= hgt ? 270 : 360)) % 180) - 90
    // Equivalent rectangles use the least rotation from U.
    const near = Number.isFinite(best) && Math.abs(value - best) <= Math.max(value, best) * 1e-11
    if (near ? Math.abs(angle) < bestAngle : value < best) {
      best = value
      bestAngle = Math.abs(angle)
      const cx = (left + right) / 2,
        cy = (top + bottom) / 2
      rect = {
        cx: ox + u * cx - v * cy,
        cy: oy + v * cx + u * cy,
        length: Math.max(w, hgt),
        width: Math.min(w, hgt),
        angle,
        area: 0,
      }
    }
  }
  check(rect && Number.isFinite(area), '区域尺寸超出计算范围')
  rect.area = Math.abs(area) / 2
  // A partial arc or a few coincident corners do not establish a circular footprint.
  // Require a full rim, geometric agreement and sufficiently even angular coverage.
  if (
    n >= 16 &&
    rect.width >= rect.length * 0.95 &&
    rect.area > 0.73 * best &&
    rect.area < 0.83 * best
  ) {
    const rim = Array.from(h, i => ({ x: p[3 * i], y: p[3 * i + 1] }))
    const fit = fitCircle(rim)
    const { x, y } = fit.center
    const angles = rim.map(t => Math.atan2(t.y - y, t.x - x))
    let gap = 0
    for (let i = 0; i < n; i++)
      gap = Math.max(gap, (angles[(i + 1) % n] - angles[i] + Math.PI * 2) % (Math.PI * 2))
    if (
      gap <= Math.PI / 5 &&
      fit.rms <= fit.radius * 0.012 &&
      Math.max(fit.max, -fit.min) <= fit.radius * 0.03
    )
      rect.circle = { x, y, diameter: fit.radius * 2, rms: fit.rms }
  }
  return rect
}
export function corners(f: Footprint) {
  const r = (f.angle * Math.PI) / 180,
    c = Math.cos(r),
    s = Math.sin(r)
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a, b]) => ({
    x: f.cx + (a * c * f.length - b * s * f.width) / 2,
    y: f.cy + (a * s * f.length + b * c * f.width) / 2,
  }))
}

import { check, type Section } from './model.ts'
import { guidesFor } from './profile-tools.ts'
import type { Scale } from './scale.ts'

export interface Seam {
  sign: 1 | -1
  /** Positive normal offset in mm. Above the reference for a raised bead,
   * below each independently fitted side for a panel gap. */
  level: number
}

export function seamOptions(q: Seam) {
  check(
    q && (q.sign === 1 || q.sign === -1) && Number.isFinite(q.level) && q.level > 0 && q.level <= 1e9,
    '凸起方向或测宽偏移无效',
  )
  return { sign: q.sign, level: q.level }
}

export function seamScale(scale: Scale, measured: boolean) {
  const x = measured ? scale.x : scale.column,
    z = scale.z
  check(x && z && Number.isFinite(x) && Number.isFinite(z) && x > 0 && z > 0, '请先标定横向和高度')
  return { x, z }
}

export function flankAxes(s: Section, pins: number[], scale: Scale, left: number) {
  const [a, b, c, d] = pins
  check(a >= 0 && d < s.values.length && b - a >= 2 && d - c >= 2 && c - b >= 3, '两侧基面位置无效')
  check(
    pins.every(i => s.valid[i]),
    '基面端点无效',
  )
  const { x, z } = seamScale(scale, !!s.x)
  const X = (i: number) => (s.x ? s.x[i] : left + i) * x
  const Z = (i: number) => s.values[i] * z
  let sideA = 0,
    sideB = 0,
    prevX = 0,
    ascending = 0
  for (let j = a; j <= d; j++) {
    if (!s.valid[j]) {
      check(j < b || j > c, '中间轮廓有缺测')
      continue
    }
    const u = X(j),
      v = Z(j)
    check(Number.isFinite(u) && Number.isFinite(v), '截面坐标无效')
    if (j !== a) {
      const side = Math.sign(u - prevX)
      check(side && (!ascending || side === ascending), 'X 坐标不单调')
      ascending = side
    }
    prevX = u
    if (j <= b) sideA++
    if (j >= c) sideB++
  }
  check(sideA >= 3 && sideB >= 3, '基面有效点不足')
  return { X, Z, z, ascending }
}

/** Centered vertical regression avoids using the absolute scanner origin
 * to compute the slope. The optional open interval excludes the joint. */
export function fitFlank(
  s: Section,
  X: (i: number) => number,
  Z: (i: number) => number,
  from: number,
  to: number,
  skipA = to,
  skipB = to,
) {
  let n = 0,
    xm = 0,
    zm = 0,
    xx = 0,
    xz = 0
  for (let j = from; j <= to; j++) {
    if (!s.valid[j] || (j > skipA && j < skipB)) continue
    const u = X(j),
      v = Z(j)
    n++
    const dx = u - xm
    xm += dx / n
    zm += (v - zm) / n
    xx += dx * (u - xm)
    xz += dx * (v - zm)
  }
  check(n >= 3 && xx > 0 && Number.isFinite(xz + xx), '基面有效点不足')
  const slope = xz / xx,
    norm = Math.hypot(1, slope)
  const base = (u: number) => zm + slope * (u - xm)
  return { base, slope, norm, n }
}

/** Fit z(x) on both flanks in millimetres. Cut the intervening profile at
 * a signed normal distance from this line. Integrate only the portion above
 * that cut, with fractional intersections on both sides of each lobe. */
export function seamProfile(s: Section, pins: number[], q: Seam, scale: Scale, left = 0, draw = false) {
  const [a, b, c, d] = pins
  const { sign, level } = q
  const { X, Z, z } = flankAxes(s, pins, scale, left)
  const { base, norm, n } = fitFlank(s, X, Z, a, d, b, c)
  const normal = (j: number) => (sign * (Z(j) - base(X(j)))) / norm
  let sum = 0
  for (let j = a; j <= d; j++)
    if ((j <= b || j >= c) && s.valid[j]) {
      const residual = normal(j)
      check(Math.abs(residual) < level, '基面偏差达到测宽高度')
      sum += residual * residual
    }
  let height = 0,
    dip = 0,
    peak = b,
    area = 0,
    runs = 0
  let start = NaN,
    end = NaN,
    first = NaN,
    last = NaN
  let u = X(b),
    f = normal(b) - level
  for (let j = b + 1; j <= c; j++) {
    const v = X(j),
      h = normal(j),
      g = h - level
    if (j < c) {
      if (h > height) {
        height = h
        peak = j
      }
      dip = Math.max(dip, -h)
    }
    if (f > 0 || g > 0) {
      const from = f <= 0 ? -f / (g - f) : 0
      const to = g <= 0 ? f / (f - g) : 1
      if (f <= 0) {
        runs++
        start = j - 1 + from
        first = u + (v - u) * from
      }
      if (g <= 0) {
        end = j - 1 + to
        last = u + (v - u) * to
      }
      area += 0.5 * (Math.max(0, f) + Math.max(0, g)) * Math.abs(v - u) * norm * (to - from)
    }
    u = v
    f = g
  }
  if (runs !== 1) start = end = NaN
  const width = runs === 1 ? Math.abs(last - first) * norm : runs === 0 ? 0 : NaN
  const center = runs === 1 ? (last + first) / 2 : NaN
  const rms = Math.sqrt(sum / n)
  check(
    Number.isFinite(height + area + dip + rms) && (runs !== 1 || Number.isFinite(center + width)),
    '截面量值超出范围',
  )
  const guides = draw ? guidesFor(pins) : undefined
  if (guides) {
    const trace = (k: number, mm: number) => ({ x: k, y: (base(mm) + sign * level * norm) / z })
    guides.paths.push(
      [
        { x: a, y: base(X(a)) / z },
        { x: d, y: base(X(d)) / z },
      ],
      [trace(b, X(b)), trace(c, X(c))],
    )
    if (runs === 1) guides.dots.push(trace(start, first), trace(end, last))
    if (height > level) guides.dots.push({ x: peak, y: s.values[peak] })
  }
  return { height, width, area, dip, center, runs, rms, start, end, guides }
}

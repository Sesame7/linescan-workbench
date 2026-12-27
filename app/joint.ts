import { check, type Section } from './model.ts'
import { guidesFor } from './profile-tools.ts'
import type { Scale } from './scale.ts'
import { fitFlank, flankAxes, type Seam } from './seam.ts'

/** Project the two measured lip crossings on the bisector of the flank
 * tangents, then measure right minus left along the common normal at the
 * midpoint. "Right" is increasing column index even on a decreasing X axis. */
export function jointProfile(s: Section, pins: number[], q: Seam, scale: Scale, left = 0, draw = false) {
  const [a, b, c, d] = pins,
    { level, sign } = q
  const axes = flankAxes(s, pins, scale, left)
  const x0 = axes.X(b),
    z0 = axes.Z(b)
  const X = (i: number) => axes.X(i) - x0,
    Z = (i: number) => axes.Z(i) - z0
  const A = fitFlank(s, X, Z, a, b),
    B = fitFlank(s, X, Z, c, d)
  const ta = Math.atan(A.slope),
    tb = Math.atan(B.slope),
    mid = (ta + tb) / 2
  const cos = Math.cos(mid),
    sin = Math.sin(mid)
  const angle = (Math.abs(ta - tb) * 180) / Math.PI
  check(angle < 90, '两侧基面夹角过大')
  type Base = typeof A
  const depth = (f: Base, i: number) => (sign * (f.base(X(i)) - Z(i))) / f.norm
  let sum = 0
  for (let i = a; i <= d; i++)
    if ((i <= b || i >= c) && s.valid[i]) {
      const v = depth(i <= b ? A : B, i)
      check(Math.abs(v) < level, '基面偏差达到测宽深度')
      sum += v * v
    }

  // Require one connected recess below BOTH local surfaces. A step, a
  // solitary bad return or two adjacent notches must not become one gap.
  let first = -1,
    last = -1,
    common = -1,
    endCommon = -1
  const ambiguous = '存在多处凹入，无法确定唯一接缝'
  for (let i = b + 1; i < c; i++) {
    const lowA = depth(A, i) > level,
      lowB = depth(B, i) > level
    if (lowA && first < 0) first = i
    if (lowB) last = i
    if (lowA && lowB) {
      check(common < 0 || endCommon === i - 1, ambiguous)
      if (common < 0) common = i
      endCommon = i
    }
  }
  check(common >= 0, '未找到低于两侧基面的接缝')
  check(endCommon > common, '接缝内有效采样不足')
  for (let i = first; i < common; i++) check(depth(A, i) > level, ambiguous)
  for (let i = endCommon + 1; i <= last; i++) check(depth(B, i) > level, ambiguous)

  const at = (f: Base, i: number, j: number) => {
    const a = depth(f, i),
      b = depth(f, j)
    const k = (level - a) / (b - a)
    const x = X(i) + k * (X(j) - X(i)),
      z = Z(i) + k * (Z(j) - Z(i))
    return { col: i + k * (j - i), x, z, t: x * cos + z * sin }
  }
  const p = at(A, first - 1, first),
    r = at(B, last + 1, last)
  const width = (r.t - p.t) * axes.ascending
  check(width > 0, '接缝边缘投影交叉')
  const t = (p.t + r.t) / 2
  const normal = (side: Base) => (side.base(t * cos) - t * sin) / (cos + side.slope * sin)
  const l = normal(A),
    h = normal(B)
  const flush = sign * (h - l),
    center = x0 + (p.x + r.x) / 2,
    rms = Math.sqrt(sum / (A.n + B.n))
  check(Number.isFinite(width + flush + angle + center + rms), '截面量值超出范围')

  const guides = draw ? guidesFor(pins) : undefined
  if (guides) {
    const raw = (value: number) => (value + z0) / axes.z
    const guide = (f: Base, i: number) => ({ x: i, y: raw(f.base(X(i))) })
    const atNormal = (v: number) => {
      const x = t * cos - v * sin
      let i = b
      while (i < c - 1 && (X(i + 1) - x) * axes.ascending < 0) i++
      return { x: i + (x - X(i)) / (X(i + 1) - X(i)), y: raw(t * sin + v * cos) }
    }
    const u = atNormal(l),
      v = atNormal(h)
    guides.paths.push([guide(A, a), u], [v, guide(B, d)], [u, v])
    guides.dots.push({ x: p.col, y: raw(p.z) }, { x: r.col, y: raw(r.z) })
  }
  return { width, flush, angle, center, rms, start: p.col, end: r.col, guides }
}

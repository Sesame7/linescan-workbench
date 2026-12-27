import type { XYZ } from './geometry.ts'
import type { Vec } from './rigid.ts'
import { check } from './model.ts'

export interface SlabContact {
  line: number
  col: number
  raw: XYZ
  residual: number
}
export interface Slab {
  contacts?: [SlabContact, SlabContact]
  deviation: number
  width: number
  lower: number
  resolved: boolean
  normal: XYZ
  low: number
  high: number
}
export const slabLimit = 2_000_000
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const unit = (a: Vec): Vec => {
  const d = Math.hypot(...a)
  return [a[0] / d, a[1] / d, a[2] / d]
}
const axes: Vec[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
interface Support {
  width: number
  low: number
  high: number
  pair: Vec
  normal: Vec
}
function support(p: Float64Array, normal: Vec): Support {
  const [x, y, z] = normal
  let lo = 0,
    hi = 0,
    a = 0,
    b = 0
  const ox = p[0],
    oy = p[1],
    oz = p[2]
  for (let i = 3; i < p.length; i += 3) {
    const h = (p[i] - ox) * x + (p[i + 1] - oy) * y + (p[i + 2] - oz) * z
    if (h < lo) {
      lo = h
      a = i
    }
    if (h > hi) {
      hi = h
      b = i
    }
  }
  return {
    width: hi - lo,
    low: a / 3,
    high: b / 3,
    pair: [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
    normal,
  }
}

// D = { v : |(p_i - p_j) · v| <= 1 for every pair }. A unit direction
// with width w reaches length 1/w in D. A subset of these constraints
// encloses D, so its farthest vertex bounds the true minimum from below.
// Store one vertex for each antipodal pair. Intersections of the new
// positive face with two old planes give every new vertex up to sign.
const slack = 1e-10
function refine(vertices: Vec[], planes: Vec[], d: Vec) {
  const out = vertices.filter(v => Math.abs(dot(d, v)) <= 1 + slack)
  for (let i = 0; i < planes.length; i++) {
    const a = planes[i],
      da = cross(d, a)
    for (let j = 0; j < i; j++) {
      const b = planes[j],
        det = dot(da, b)
      if (Math.abs(det) < 1e-14) continue
      const ab = cross(a, b),
        bd = cross(b, d)
      for (const s of [-1, 1])
        for (const t of [-1, 1]) {
          const q: Vec = [
            (ab[0] + s * bd[0] + t * da[0]) / det,
            (ab[1] + s * bd[1] + t * da[1]) / det,
            (ab[2] + s * bd[2] + t * da[2]) / det,
          ]
          if (planes.every(h => Math.abs(dot(q, h)) <= 1 + slack)) out.push(q)
        }
    }
  }
  planes.push(d)
  return out
}
const wider = (a: Support, b: Support) => (a.width > b.width ? a : b)

/** Scale three independent support pairs to a unit box. Their triangular
 * coordinates avoid mixing very small thickness with large world offsets. */
function frame(p: Float64Array) {
  const a = axes.map(n => support(p, n)).reduce(wider)
  const x = unit(a.pair)
  const side = unit(cross(x, Math.abs(x[0]) < 0.8 ? axes[0] : axes[1]))
  const b = wider(support(p, side), support(p, cross(x, side)))
  const z = unit(cross(x, b.pair)),
    y = unit(cross(z, x))
  const c = support(p, z)
  const xx = dot(a.pair, x),
    yx = dot(b.pair, x),
    yy = dot(b.pair, y),
    zx = dot(c.pair, x),
    zy = dot(c.pair, y),
    zz = dot(c.pair, z)
  check(xx > 0 && yy > 2e-12 * xx && Number.isFinite(xx + yy + zz), '测点共线或平面方向不确定')
  return {
    span: xx,
    first: c,
    vector([r, s, t]: Vec): Vec {
      const u = r / xx,
        v = (s - u * yx) / yy,
        w = (t - u * zx - v * zy) / zz
      return [
        u * x[0] + v * y[0] + w * z[0],
        u * x[1] + v * y[1] + w * z[1],
        u * x[2] + v * y[2] + w * z[2],
      ]
    },
    plane(d: Vec): Vec {
      const r = dot(d, z) / zz,
        s = (dot(d, y) - r * zy) / yy,
        t = (dot(d, x) - r * zx - s * yx) / xx
      return [t, s, r]
    },
  }
}

/** The reported upper bound always comes from projecting every retained
 * point. A work limit returns the unresolved bracket, never a local optimum
 * presented as the global minimum. */
export function minimumSlab(p: Float64Array, fit: XYZ, iterations = 40): Slab {
  check(
    p.length >= 12 && p.length % 3 === 0 && p.length <= slabLimit * 3 && p.every(Number.isFinite),
    '最小区域平面需要四至两百万个有效点',
  )
  const basis = frame(p)
  const seed = unit([fit.x, fit.y, fit.z])
  check(seed.every(Number.isFinite), '测点共线或平面方向不确定')
  let best = support(p, seed)
  if (basis.first.width < best.width) best = basis.first
  const roundoff = 2e-12 * basis.span
  const tolerance = () => roundoff * 4 + 1e-8 * best.width
  let lower = 0
  let vertices: Vec[] = [
    [1, 1, 1],
    [1, 1, -1],
    [1, -1, 1],
    [1, -1, -1],
  ]
  const planes = axes.slice()
  for (let i = 0; i <= iterations && vertices.length && best.width - lower > tolerance(); i++) {
    let far = 0,
      direction: Vec = seed
    for (const v of vertices) {
      const q = basis.vector(v)
      const d = Math.hypot(...q)
      if (d > far) {
        far = d
        direction = q
      }
    }
    if (!Number.isFinite(far) || !far || 1 / far > best.width + tolerance()) break
    lower = Math.max(lower, Math.min(best.width, 1 / far - roundoff))
    if (best.width - lower <= tolerance() || i === iterations) break
    const test = support(p, unit(direction))
    if (test.width < best.width) best = test
    if (best.width - lower <= tolerance()) break
    vertices = refine(vertices, planes, basis.plane(test.pair))
  }
  let [x, y, z] = best.normal,
    { low, high } = best
  if (dot(best.normal, seed) < 0) {
    x = -x
    y = -y
    z = -z
    ;[low, high] = [high, low]
  }
  const deviation =
    (Math.atan2(Math.hypot(...cross(best.normal, seed)), Math.abs(dot(best.normal, seed))) * 180) /
    Math.PI
  return {
    width: best.width,
    lower: Math.min(best.width, lower),
    resolved: best.width - lower <= tolerance(),
    normal: { x, y, z },
    low,
    high,
    deviation,
  }
}

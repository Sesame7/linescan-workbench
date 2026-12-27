import { check } from './model.ts'
import type { XY } from './view.ts'

export interface XYZ extends XY {
  z: number
}
export const delta = (a: XYZ, b: XYZ): XYZ => ({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z })
const length = (v: XYZ) => Math.hypot(v.x, v.y, v.z)
export const separation = (a: XYZ, b: XYZ) => length(delta(a, b))
export function angleAt(a: XYZ, b: XYZ, c: XYZ) {
  const u = delta(b, a),
    v = delta(b, c)
  const du = length(u),
    dv = length(v)
  check(du > 0 && dv > 0, '角的顶点与端点重合')
  const x = u.x / du,
    y = u.y / du,
    z = u.z / du,
    i = v.x / dv,
    j = v.y / dv,
    k = v.z / dv
  return (
    (Math.atan2(Math.hypot(y * k - z * j, z * i - x * k, x * j - y * i), x * i + y * j + z * k) * 180) /
    Math.PI
  )
}
const cross = (a: XY, b: XY, c: XY) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
function intersects(a: XY, b: XY, c: XY, d: XY) {
  for (const axis of ['x', 'y'] as const) {
    if (
      Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
      Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis])
    )
      return false
  }
  return (
    Math.sign(cross(a, b, c)) * Math.sign(cross(a, b, d)) <= 0 &&
    Math.sign(cross(c, d, a)) * Math.sign(cross(c, d, b)) <= 0
  )
}
export function polygon(points: XY[]) {
  const n = points.length
  check(n >= 3, '面积至少需要三个点')
  let sum = 0,
    perimeter = 0
  for (let i = 0; i < n; i++) {
    const a = points[i],
      b = points[(i + 1) % n]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    check(len > 0, '相邻顶点重合')
    sum += cross(points[0], a, b)
    perimeter += len
    for (let j = i + 2; j < n; j++) {
      if (!i && j === n - 1) continue
      check(!intersects(a, b, points[j], points[(j + 1) % n]), '多边形边界相交')
    }
  }
  check(Number.isFinite(sum) && Math.abs(sum) > 1e-14 * perimeter ** 2, '顶点共线或面积过小')
  return { area: Math.abs(sum) / 2, perimeter }
}

export interface Residuals {
  rms: number
  pv: number
  min: number
  max: number
  count: number
}
export class Errors {
  private sum = 0
  private hi = -Infinity
  private lo = Infinity
  private n = 0
  add(d: number) {
    this.hi = Math.max(this.hi, d)
    this.lo = Math.min(this.lo, d)
    this.sum += d * d
    this.n++
  }
  result(): Residuals {
    check(this.n > 0 && Number.isFinite(this.sum), '残差超出计算范围')
    return {
      min: this.lo,
      max: this.hi,
      rms: Math.sqrt(this.sum / this.n),
      pv: this.hi - this.lo,
      count: this.n,
    }
  }
}
/** Solve in a local coordinate frame to preserve small features at large absolute positions. */
function moments(points: XY[]) {
  const n = points.length
  check(n >= 2, '至少需要两个点')
  const a = points[0]
  let x = 0,
    y = 0
  for (const p of points) {
    x += p.x - a.x
    y += p.y - a.y
  }
  x /= n
  y /= n
  let xx = 0,
    xy = 0,
    yy = 0,
    bx = 0,
    by = 0
  const local = (p: XY) => ({ x: p.x - a.x - x, y: p.y - a.y - y })
  for (const p of points) {
    const { x: u, y: v } = local(p)
    xx += u * u
    xy += u * v
    yy += v * v
    const rr = u * u + v * v
    bx += rr * u
    by += rr * v
  }
  check(Number.isFinite(xx + yy) && xx + yy > 0, '测点重合或超出计算范围')
  return { xx, xy, yy, bx, by, local, center: { x: a.x + x, y: a.y + y } }
}
export function fitLine(points: XY[]) {
  const { xx, xy, yy, local, center } = moments(points)
  check(Math.hypot(xx - yy, 2 * xy) > 1e-12 * (xx + yy), '测点没有明确的直线方向')
  const rad = Math.atan2(2 * xy, xx - yy) / 2
  const u = Math.cos(rad),
    v = Math.sin(rad)
  const errors = new Errors()
  let lo = Infinity,
    hi = -Infinity
  for (const p of points) {
    const { x, y } = local(p)
    const t = u * x + v * y
    lo = Math.min(t, lo)
    hi = Math.max(t, hi)
    errors.add(-v * x + u * y)
  }
  const at = (t: number) => ({ x: center.x + t * u, y: center.y + t * v })
  return { ...errors.result(), a: at(lo), b: at(hi), angle: (rad * 180) / Math.PI, span: hi - lo }
}
/** Centered algebraic least squares with radial residuals in measurement units. */
export function fitCircle(points: XY[]) {
  check(points.length >= 3, '拟合圆至少需要三个点')
  const { xx, xy, yy, bx, by, local, center } = moments(points)
  const det = xx * yy - xy * xy
  check(det > 1e-12 * (xx + yy) ** 2, '测点近似共线，无法拟合圆')
  const cx = (bx * yy - by * xy) / (2 * det),
    cy = (by * xx - bx * xy) / (2 * det)
  const radius = Math.sqrt((xx + yy) / points.length + cx * cx + cy * cy)
  const errors = new Errors()
  for (const p of points) {
    const { x, y } = local(p)
    errors.add(Math.hypot(x - cx, y - cy) - radius)
  }
  return { ...errors.result(), center: { x: center.x + cx, y: center.y + cy }, radius }
}

/** Orthogonal Jacobi rotations for the 3D covariance and 4D quaternion systems.
 * Input is a small, symmetric scratch matrix. The eigenvectors are columns. */
export function symmetric(a: number[][]) {
  const n = a.length
  const size = Math.max(...a.flat().map(Math.abs))
  check(Number.isFinite(size), '坐标超出计算范围')
  const v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Number(i === j)))
  for (let iter = 0; iter < 64; iter++) {
    let p = 0,
      q = 1
    for (let i = 0; i < n - 1; i++)
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(a[i][j]) > Math.abs(a[p][q])) {
          p = i
          q = j
        }
      }
    if (Math.abs(a[p][q]) <= 1e-15 * size) break
    const rad = Math.atan2(2 * a[p][q], a[q][q] - a[p][p]) / 2
    const c = Math.cos(rad),
      s = Math.sin(rad)
    const pp = a[p][p],
      qq = a[q][q],
      pq = a[p][q]
    a[p][p] = c * c * pp - 2 * c * s * pq + s * s * qq
    a[q][q] = s * s * pp + 2 * c * s * pq + c * c * qq
    a[p][q] = a[q][p] = 0
    for (let k = 0; k < n; k++) {
      if (k !== p && k !== q) {
        const u = a[k][p],
          w = a[k][q]
        a[p][k] = a[k][p] = c * u - s * w
        a[q][k] = a[k][q] = s * u + c * w
      }
      const u = v[k][p],
        w = v[k][q]
      v[k][p] = c * u - s * w
      v[k][q] = s * u + c * w
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => a[i][i] - a[j][j])
  return { v, order }
}

function normalOf(a: number[][]): XYZ {
  const trace = a[0][0] + a[1][1] + a[2][2]
  check(Number.isFinite(trace) && trace > 0, '测点重合或超出计算范围')
  const {
    v,
    order: [i, j],
  } = symmetric(a)
  check(a[j][j] - a[i][i] > 1e-12 * trace, '测点共线或平面方向不确定')
  const sign = Math.sign([v[2][i], v[1][i], v[0][i]].find(x => Math.abs(x) > 1e-10)!)
  return { x: v[0][i] * sign, y: v[1][i] * sign, z: v[2][i] * sign }
}

export interface Plane {
  center: XYZ
  normal: XYZ
}
export interface PlaneResult extends Plane, Residuals {
  total: number
  slab?: import('./slab.ts').Slab
}
export function signedDistance({ center, normal }: Plane, x: number, y: number, z: number) {
  return (x - center.x) * normal.x + (y - center.y) * normal.y + (z - center.z) * normal.z
}
/** One-pass centered covariance, without storing a second copy of a height map. */
export class PlaneMoments {
  private n = 0
  private ox = 0
  private oy = 0
  private oz = 0
  private mx = 0
  private my = 0
  private mz = 0
  private xx = 0
  private xy = 0
  private xz = 0
  private yy = 0
  private yz = 0
  private zz = 0
  add(x: number, y: number, z: number) {
    if (!this.n) {
      this.ox = x
      this.oy = y
      this.oz = z
    }
    x -= this.ox
    y -= this.oy
    z -= this.oz
    const u = x - this.mx,
      v = y - this.my,
      w = z - this.mz
    this.n++
    this.mx += u / this.n
    this.my += v / this.n
    this.mz += w / this.n
    this.xx += u * (x - this.mx)
    this.xy += u * (y - this.my)
    this.xz += u * (z - this.mz)
    this.yy += v * (y - this.my)
    this.yz += v * (z - this.mz)
    this.zz += w * (z - this.mz)
  }
  solve(): Plane {
    check(this.n >= 3, '拟合平面至少需要三个有效点')
    const { xx, xy, xz, yy, yz, zz } = this
    const normal = normalOf([
      [xx, xy, xz],
      [xy, yy, yz],
      [xz, yz, zz],
    ])
    return { normal, center: { x: this.ox + this.mx, y: this.oy + this.my, z: this.oz + this.mz } }
  }
}
export function fitPlane(points: XYZ[]): PlaneResult {
  const stats = new PlaneMoments(),
    errors = new Errors()
  for (const p of points) stats.add(p.x, p.y, p.z)
  const plane = stats.solve()
  for (const p of points) errors.add(signedDistance(plane, p.x, p.y, p.z))
  return { ...plane, ...errors.result(), total: points.length }
}

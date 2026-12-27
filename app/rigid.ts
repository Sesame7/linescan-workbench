import { check } from './model.ts'
import { symmetric } from './geometry.ts'

/** Row-major rotation maps (x - from) to (y - to). Keeping both origins avoids
 * cancellation when a small component has large survey coordinates. */
export type Vec = [number, number, number]
export interface Rigid {
  rotation: number[]
  from: Vec
  to: Vec
}
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]
export const unchanged = (): Rigid => ({ rotation: identity.slice(), from: [0, 0, 0], to: [0, 0, 0] })
export const transpose = (r: number[]) => [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]]
export const inverse = (t: Rigid): Rigid => ({ rotation: transpose(t.rotation), from: t.to, to: t.from })
export function mapped(t: Rigid, p: Float64Array | Vec, i = 0, out: Vec = [0, 0, 0]) {
  const { from, to, rotation: r } = t
  const x = p[i] - from[0],
    y = p[i + 1] - from[1],
    z = p[i + 2] - from[2]
  for (let row = 0; row < 3; row++)
    out[row] = r[3 * row] * x + r[3 * row + 1] * y + r[3 * row + 2] * z + to[row]
  return out
}
export function matrix(t: Rigid) {
  const r = t.rotation,
    c = mapped(t, [0, 0, 0])
  return [r[0], r[1], r[2], c[0], r[3], r[4], r[5], c[1], r[6], r[7], r[8], c[2], 0, 0, 0, 1]
}
function center(p: Float64Array): Vec {
  check(p.length >= 9 && p.length % 3 === 0, '至少需要三个实测点')
  let x = 0,
    y = 0,
    z = 0
  for (let i = 0; i < p.length; i += 3) {
    x += p[i] - p[0]
    y += p[i + 1] - p[1]
    z += p[i + 2] - p[2]
  }
  const n = p.length / 3
  return [x / n + p[0], y / n + p[1], z / n + p[2]]
}
function covariance(a: Float64Array, b = a) {
  check(a.length === b.length, '对应点数量不符')
  const from = center(a),
    to = a === b ? from : center(b)
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i] - from[0],
      y = a[i + 1] - from[1],
      z = a[i + 2] - from[2]
    const p = b[i] - to[0],
      q = b[i + 1] - to[1],
      r = b[i + 2] - to[2]
    m[0] += x * p
    m[1] += x * q
    m[2] += x * r
    m[3] += y * p
    m[4] += y * q
    m[5] += y * r
    m[6] += z * p
    m[7] += z * q
    m[8] += z * r
  }
  return { from, to, m }
}

/** Horn's unit-quaternion solution with equal point weights. The leading
 * eigenvalue must be isolated. No reflection, scale or shear is fitted. */
export function fitRigid(source: Float64Array, target: Float64Array): Rigid {
  const { from, to, m } = covariance(source, target)
  const [a, b, c, d, e, f, g, h, i] = m
  const n = [
    [a + e + i, f - h, g - c, b - d],
    [f - h, a - e - i, b + d, c + g],
    [g - c, b + d, e - a - i, f + h],
    [b - d, c + g, f + h, i - a - e],
  ]
  const {
    v,
    order: [, , k, j],
  } = symmetric(n)
  check(n[j][j] > 0 && n[j][j] - n[k][k] > 1e-10 * n[j][j], '对应点重合、近乎共线或无法确定唯一旋转')
  const [w, x, y, z] = v.map(row => row[j])
  return {
    from,
    to,
    rotation: [
      1 - 2 * (y * y + z * z),
      2 * (x * y - z * w),
      2 * (x * z + y * w),
      2 * (x * y + z * w),
      1 - 2 * (x * x + z * z),
      2 * (y * z - x * w),
      2 * (x * z - y * w),
      2 * (y * z + x * w),
      1 - 2 * (x * x + y * y),
    ],
  }
}
function principal(p: Float64Array) {
  const { from, m } = covariance(p)
  const n = [m.slice(0, 3), m.slice(3, 6), m.slice(6)]
  const {
    v,
    order: [, j, i],
  } = symmetric(n)
  check(n[i][i] > 0 && n[j][j] > n[i][i] * 1e-10, '点云近乎共线，无法自动配准')
  const a = v.map(row => row[i]),
    b = v.map(row => row[j])
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  return { center: from, basis: [a, b, c], size: Math.sqrt((n[i][i] * 3) / p.length) }
}

/** The 24 proper signed permutations of two right-handed principal frames.
 * Include a translation-only seed for scans that already share their axes. */
export function seeds(source: Float64Array, target: Float64Array) {
  const a = principal(source),
    b = principal(target)
  const from = a.center,
    to = b.center
  const list: Rigid[] = [{ from, to, rotation: identity.slice() }]
  for (let i = 0; i < 3; i++)
    for (const orientation of [1, -1]) {
      const perm = [i, (i + 3 + orientation) % 3, (i + 3 - orientation) % 3]
      for (const x of [1, -1])
        for (const y of [1, -1]) {
          const sign = [x, y, orientation * x * y]
          const r = new Array(9).fill(0)
          for (let k = 0; k < 3; k++)
            for (let u = 0; u < 3; u++)
              for (let v = 0; v < 3; v++) r[3 * u + v] += sign[k] * b.basis[perm[k]][u] * a.basis[k][v]
          list.push({ from, to, rotation: r })
        }
    }
  return { list, size: Math.max(a.size, b.size) }
}

import {
  PlaneMoments,
  Errors,
  signedDistance,
  type XYZ,
  type Plane,
  type PlaneResult,
} from './geometry.ts'
import { check } from './model.ts'
import { type YieldWork, unpaced } from './neighbors.ts'

export interface Datum extends PlaneResult {
  u: XYZ
  v: XYZ
  source: 'auto' | 'manual' | 'fixed'
  tilt: number
  support: number
  picked: number[]
}
/** Orthonormal right-handed frame. U follows projected +X, or +Y for an X-normal plane.
 * The fitted normal points toward increasing Z/R, with the geometry solver's vertical tie break. */
export function basis(n: XYZ) {
  const axis = Math.abs(n.x) > 0.999999 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
  const ax = n.y * axis.z - n.z * axis.y,
    ay = n.z * axis.x - n.x * axis.z,
    az = n.x * axis.y - n.y * axis.x
  const len = Math.hypot(ax, ay, az)
  const v = { x: ax / len, y: ay / len, z: az / len }
  const u = { x: v.y * n.z - v.z * n.y, y: v.z * n.x - v.x * n.z, z: v.x * n.y - v.y * n.x }
  return { u, v }
}
export function level(p: Float64Array, plane: Datum) {
  const { center: c, normal: n, u, v } = plane
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] - c.x,
      y = p[i + 1] - c.y,
      z = p[i + 2] - c.z
    p[i] = x * u.x + y * u.y + z * u.z
    p[i + 1] = x * v.x + y * v.y + z * v.z
    p[i + 2] = x * n.x + y * n.y + z * n.z
  }
}
function triple(p: Float64Array, a: number, b: number, c: number): Plane | undefined {
  const x = p[a],
    y = p[a + 1],
    z = p[a + 2]
  const bx = p[b] - x,
    by = p[b + 1] - y,
    bz = p[b + 2] - z,
    cx = p[c] - x,
    cy = p[c + 1] - y,
    cz = p[c + 2] - z
  const i = by * cz - bz * cy,
    j = bz * cx - bx * cz,
    k = bx * cy - by * cx
  const length = Math.hypot(i, j, k)
  if (!(length > 1e-7 * Math.hypot(bx, by, bz) * Math.hypot(cx, cy, cz))) return
  return { normal: { x: i / length, y: j / length, z: k / length }, center: { x, y, z } }
}
/** Deterministic RANSAC. Only the search is sampled, never the refinement or the final support count. */
async function dominant(p: Float64Array, keep: Uint32Array, tol: number, yieldWork: YieldWork) {
  let seed = 0xd1b54a35
  const random = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 4294967296
  }
  const sample = new Uint32Array(Math.min(keep.length, 4096))
  for (let i = 0; i < sample.length; i++)
    sample[i] = 3 * keep[Math.floor(((i + random()) * keep.length) / sample.length)]
  let best: Plane | undefined,
    score = 0,
    limit = 600
  const pick = () => 3 * keep[Math.floor(random() * keep.length)]
  for (let trial = 0; trial < limit; trial++) {
    if ((trial & 63) === 0) await yieldWork((trial / limit) * 0.45)
    const model = triple(p, pick(), pick(), pick())
    if (!model) continue
    let points = 0,
      cost = 0
    for (let j = 0; j < sample.length; j++) {
      const i = sample[j],
        d = Math.abs(signedDistance(model, p[i], p[i + 1], p[i + 2]))
      if (d <= tol) {
        points++
        cost += (d / tol) ** 2
      }
    }
    const s = points - cost * 0.4
    if (s > score) {
      score = s
      best = model
      // Require multiple trials even for near-planar scans.
      limit = Math.min(limit, Math.max(64, Math.ceil(-8 / Math.log1p(-((s / sample.length) ** 3)))))
    }
  }
  if (!best || score < Math.max(Math.min(8, keep.length), sample.length * 0.08)) return
  // Recenter the consensus by orthogonal least squares. Ignore unrelated points.
  for (let pass = 0; pass < 3; pass++) {
    const moments = new PlaneMoments()
    for (let j = 0; j < keep.length; j++) {
      const i = 3 * keep[j],
        x = p[i],
        y = p[i + 1],
        z = p[i + 2]
      if (Math.abs(signedDistance(best, x, y, z)) <= tol) moments.add(x, y, z)
      if ((j & 65535) === 65535) await yieldWork(0.45 + (0.45 * (pass + j / keep.length)) / 3)
    }
    try {
      best = moments.solve()
    } catch {
      return
    }
  }
  return best
}
export async function referencePlane(
  p: Float64Array,
  keep: Uint32Array,
  tol: number,
  manual: number[] = [],
  yieldWork: YieldWork = unpaced,
  fixed?: Plane,
): Promise<Datum | undefined> {
  check(tol > 0 && Number.isFinite(tol), '基准容差应大于零')
  let plane: Plane | undefined
  if (fixed) plane = fixed
  else if (manual.length) {
    check(manual.length >= 3 && manual.length <= 64, '选择 3 到 64 个基准点')
    const moments = new PlaneMoments()
    for (const k of manual) {
      check(Number.isSafeInteger(k) && k >= 0 && 3 * k < p.length, '基准点不在当前点云中')
      moments.add(p[k * 3], p[k * 3 + 1], p[k * 3 + 2])
    }
    plane = moments.solve()
  } else if (keep.length >= 6) plane = await dominant(p, keep, tol, yieldWork)
  if (!plane) return
  const errors = new Errors()
  let support = 0
  for (let j = 0; j < keep.length; j++) {
    const i = keep[j] * 3
    const d = signedDistance(plane, p[i], p[i + 1], p[i + 2])
    if (Math.abs(d) <= tol) {
      support++
      if (!manual.length) errors.add(d)
    }
    if ((j & 65535) === 65535) await yieldWork(0.9 + (0.1 * j) / keep.length)
  }
  if (fixed) check(support >= 3, '固定基准面附近的点不足，请复核坐标或重新取点')
  else if (manual.length) {
    for (const k of manual) errors.add(signedDistance(plane, p[3 * k], p[3 * k + 1], p[3 * k + 2]))
  } else if (support < Math.max(Math.min(8, keep.length), keep.length * 0.08)) return
  const { normal: n } = plane
  return {
    ...plane,
    ...basis(n),
    ...errors.result(),
    source: fixed ? 'fixed' : manual.length ? 'manual' : 'auto',
    total: keep.length,
    support,
    picked: manual.slice(),
    tilt: (Math.atan2(Math.hypot(n.x, n.y), Math.abs(n.z)) * 180) / Math.PI,
  }
}

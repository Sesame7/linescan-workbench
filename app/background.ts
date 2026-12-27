import { check } from './model.ts'
import { median, type WindowData, type Pace } from './window.ts'

/** Estimate the recurring profile in source order. Require three samples at
 * each position, never propagate a neighbouring column into a missing one. */
export async function profileBase(a: WindowData, byRow: boolean, tick: Pace, minimum = 3) {
  const outer = byRow ? a.height : a.width,
    inner = byRow ? a.width : a.height
  check(inner >= 3, byRow ? '逐行中位至少需要三列' : '逐列中位至少需要三行')
  const v = new Float64Array(inner),
    levels = new Float64Array(outer)
  const jump = byRow ? 1 : a.width
  for (let i = 0; i < outer; i++) {
    let count = 0
    for (let k = byRow ? i * a.width : i, j = 0; j < inner; k += jump, j++) {
      const z = a.data[k]
      if (Number.isFinite(z)) v[count++] = z
    }
    levels[i] = count < minimum ? NaN : median(v, count)
    if ((i & 15) === 15) await tick(0.25 + (0.34 * (i + 1)) / outer)
  }
  return (col: number, row: number) => levels[byRow ? row : col]
}

/** Robust trend Z(X,Y). This is an axial deviation along the measured
 * channel, unlike the perpendicular 3D plane residual used in the ruler. */
export async function trendBase(a: WindowData, tick: Pace) {
  const { width, height, data } = a
  const n = data.length
  const xAt = (k: number) => (a.x ? a.x[k] : k % width)
  const yAt = (k: number) => Math.floor(k / width)
  const expected =
    (meanX: number, meanY: number, meanZ: number, dx: number, dy: number) => (k: number) =>
      meanZ + dx * (xAt(k) - meanX) + dy * (yAt(k) - meanY)
  let base = expected(0, 0, 0, 0, 0),
    cut = Infinity
  const errors = new Float64Array(a.valid)
  for (let p = 0; p < 4; p++) {
    let count = 0,
      mx = 0,
      my = 0,
      mz = 0,
      xx = 0,
      yy = 0,
      xy = 0,
      xz = 0,
      yz = 0,
      maxZ = 0
    for (let k = 0; k < n; k++) {
      if ((k & 65535) === 0) await tick(0.24 + (0.36 * (p + k / n)) / 4)
      const z = data[k]
      if (!Number.isFinite(z) || (p && Math.abs(z - base(k)) > cut)) continue
      const x = xAt(k),
        y = yAt(k)
      const u = x - mx,
        v = y - my,
        w = z - mz
      count++
      mx += u / count
      my += v / count
      mz += w / count
      xx += u * (x - mx)
      yy += v * (y - my)
      xy += u * (y - my)
      xz += u * (z - mz)
      yz += v * (z - mz)
      maxZ = Math.max(maxZ, Math.abs(z))
    }
    const det = xx * yy - xy * xy
    if (p && (!(det > xx * yy * 1e-12) || count < a.valid / 2)) break
    check(height >= 2 && width >= 2 && count >= 6 && det > xx * yy * 1e-12, '拟合范围或有效点不足')
    const dx = (xz * yy - yz * xy) / det,
      dy = (yz * xx - xz * xy) / det
    check([dx, dy, mz].every(Number.isFinite), '趋势面计算超出范围')
    base = expected(mx, my, mz, dx, dy)
    if (p === 3 || (count === a.valid && p > 0)) break
    let used = 0
    for (let k = 0; k < n; k++)
      if (Number.isFinite(data[k])) errors[used++] = Math.abs(data[k] - base(k))
    cut = Math.max(128 * Number.EPSILON * Math.max(1, maxZ), (4.5 * median(errors, used)) / 0.67448975)
  }
  return (col: number, row: number) => base(row * width + col)
}

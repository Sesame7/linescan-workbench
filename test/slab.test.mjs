import assert from 'node:assert/strict'
import test from 'node:test'
import { minimumSlab } from '../app/slab.ts'
import { fitPlane } from '../app/geometry.ts'
const axis = p => fitPlane(p.map(([x, y, z]) => ({ x, y, z }))).normal
function brute(p) {
  const d = []
  for (let i = 0; i < p.length; i++) for (let j = 0; j < i; j++) d.push(p[i].map((x, k) => x - p[j][k]))
  let width = Infinity
  for (let i = 0; i < d.length; i++)
    for (let j = 0; j < i; j++) {
      const [a, b, c] = d[i],
        [x, y, z] = d[j]
      const m = b * z - c * y,
        n = c * x - a * z,
        s = a * y - b * x,
        h = Math.hypot(m, n, s)
      if (!h) continue
      const heights = p.map(([k, l, v]) => m * (k - p[0][0]) + n * (l - p[0][1]) + s * (v - p[0][2]))
      width = Math.min(width, (Math.max(...heights) - Math.min(...heights)) / h)
    }
  return width
}
let seed = 72356
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296 - 0.5

const solve = (p, ...rest) => minimumSlab(new Float64Array(p.flat()), axis(p), ...rest)
test('opposing skew edges, flat plates, duplicates and a flipped seed give the expected supporting pair', () => {
  const t = [
    [1, 1, 1],
    [1, -1, -1],
    [-1, 1, -1],
    [-1, -1, 1],
  ]
  const a = minimumSlab(new Float64Array(t.flat()), { x: 0, y: 0, z: -1 })
  assert.equal(a.width, 2)
  assert.ok(a.resolved)
  assert.equal(a.normal.z, -1)
  assert.equal(t[a.high][2], -1)
  assert.equal(t[a.low][2], 1)
  const p = [
    [1, 2, 3],
    [-2, 0, -2],
    [1, 2, 3],
    [2, 1, 3],
    [0, 3, 3],
  ]
  const result = solve(p)
  assert.ok(result.resolved)
  assert.ok(result.width < 1e-12)
  assert.equal(result.lower, 0)
})
test('bounds contain exhaustive face and edge-pair widths at varying aspect ratios and large origins', () => {
  for (let i = 0; i < 320; i++) {
    const n = 4 + (i % 10)
    const p = Array.from({ length: n }, () => {
      const a = random(),
        b = random(),
        z = random() * (i % 3 === 0 ? 1e-5 : i % 3 === 1 ? 1 : 0.2)
      return i % 4 === 0
        ? [1e9 + a, -9e7 + b, 8e7 + z + a * 3]
        : i % 4 === 1
          ? [a, b, z + 9 * b - a]
          : [a, b, z]
    })
    const est = solve(p),
      t = brute(p)
    assert.ok(est.resolved)
    assert.ok(est.lower <= t + 2e-11 && est.width >= t - 2e-11)
    assert.ok(Math.abs(est.width - t) < 1e-10 + 1e-8 * t)
    assert.ok(est.deviation >= 0 && est.deviation <= 90)
    const { x, y, z } = est.normal
    const gap = p[est.high].map((v, k) => v - p[est.low][k])
    assert.ok(Math.abs(gap[0] * x + gap[1] * y + gap[2] * z - est.width) < 1e-12)
  }
})
test('early stops report bounds and degenerate or non-finite scans are refused', () => {
  const p = [
    [-2, 1, 1],
    [1, 0, 0],
    [2, 6, -3],
    [0, 4, 1],
    [5, 2, 6],
  ]
  const est = solve(p, 0)
  const actual = brute(p)
  assert.equal(est.resolved, false)
  assert.ok(est.lower < actual && actual <= est.width)
  const normal = { x: 0, y: 0, z: 1 }
  assert.throws(() => minimumSlab(new Float64Array(12), normal))
  assert.throws(() => minimumSlab(new Float64Array(9), normal))
  assert.throws(() => minimumSlab(Float64Array.from([1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, NaN]), normal))
  assert.throws(() => minimumSlab(Float64Array.from([1, 2, 3, 2, 4, 6, 0, 0, 0, 4, 8, 12]), normal))
})

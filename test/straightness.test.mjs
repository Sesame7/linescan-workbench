import { test } from 'node:test'
import assert from 'node:assert/strict'
import { minimumBand, zoneFit } from '../app/straightness.ts'
import { longitudinal } from '../app/line-fit.ts'

function brute(points) {
  let best = Infinity
  for (const a of points)
    for (const b of points) {
      const dx = b.x - a.x,
        dy = b.y - a.y
      const length = Math.hypot(dx, dy)
      if (!length) continue
      const projections = points.map(p => ((p.y - a.y) * dx - (p.x - a.x) * dy) / length)
      best = Math.min(best, Math.max(...projections) - Math.min(...projections))
    }
  return best
}
const close = (a, b, tol = 1e-10) =>
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), a + ' != ' + b)
test('minimum strip width and support points agree with exhaustive orientations, with ties and duplicates', () => {
  let seed = 117
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  for (let k = 0; k < 1500; k++) {
    const n = 3 + Math.floor(rnd() * 24),
      shape = k % 4
    const points = Array.from({ length: n }, () => {
      const x = rnd() - 0.5,
        y = rnd() - 0.5
      if (shape === 0) return { x: Math.round(x * 4), y: Math.round(y * 6) }
      if (shape === 1) return { x: 1e10 + x, y: -3e11 + 3 * x + 0.0005 * y }
      if (shape === 2) return { x: Math.cos(8 * x), y: Math.sin(8 * x) }
      return { x: x * 1e4, y: y * 0.01 }
    })
    const expected = brute(points)
    if (!Number.isFinite(expected)) continue
    const b = minimumBand(points)
    close(b.width, expected)
    const d = i => (points[i].x - b.x0) * b.nx + (points[i].y - b.y0) * b.ny - b.mid
    close(d(b.lower), -expected / 2)
    close(d(b.upper), expected / 2)
    close(d(b.first), d(b.last))
    close(Math.abs(d(b.first)), expected / 2)
    for (let i = 0; i < n; i++) assert.ok(Math.abs(d(i)) <= expected / 2 + 1e-10)
  }
})
test('a known bend, exact tilt, missing positions and rotation distinguish least squares and minimum width', () => {
  const raw = Float64Array.of(0, 0, 1, 0, 0, 0, 0, 0, 0)
  const r = zoneFit(raw, () => true, 1)
  close(r.zone.width, 1)
  close(r.residuals[2], 0.5)
  close(r.slope, 0)
  close(r.intercept, 0.5)
  const ls = longitudinal(raw, () => true)
  assert.ok(Math.max(...ls.residuals) - Math.min(...ls.residuals) > 1)
  const tilt = Float64Array.of(12, 99, 12.8, NaN, 13.6, 14)
  const straight = zoneFit(tilt, i => i !== 1, 0.5)
  assert.equal(straight.zone.width, 0)
  close(straight.slope, 0.4)
  assert.deepEqual(Array.from(straight.residuals), [0, NaN, 0, NaN, 0, 0])
  const rotated = minimumBand([...raw].map((y, x) => ({ x: 0.6 * x - 0.8 * y, y: 0.8 * x + 0.6 * y })))
  close(rotated.width, 1)
  const vertical = zoneFit(Float64Array.of(-20, 30, -20, 30), () => true, 1)
  close(
    vertical.zone.width,
    brute([
      { x: 0, y: -20 },
      { x: 1, y: 30 },
      { x: 2, y: -20 },
      { x: 3, y: 30 },
    ]),
  )
  const few = zoneFit(tilt, i => i >= 4, 0.1)
  assert.equal(few.zone, undefined)
  assert.ok(few.residuals.every(Number.isNaN))
  assert.throws(() => zoneFit(raw, () => true, 0))
})

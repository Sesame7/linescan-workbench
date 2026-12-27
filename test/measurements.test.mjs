import { test } from 'node:test'
import assert from 'node:assert/strict'
import { angleAt, polygon, fitCircle, fitLine, fitPlane, separation } from '../app/geometry.ts'
import { gridAxes, spatialAxes } from '../app/scale.ts'
import { geometry } from '../app/dimensions.ts'
import { sectionMeasure } from '../app/profile-tools.ts'
import { planeInBox } from '../app/plane.ts'
import { input, tiff, open } from './helpers.mjs'
const near = (x, y, tol = 1e-8) => assert.ok(Math.abs(x - y) <= tol, `${x} != ${y}`)
const p = (x, y, z = 0) => ({ x, y, z })
const unit = gridAxes({})
function section(values, x) {
  return {
    line: 0,
    channel: 'height',
    values: Float64Array.from(values),
    valid: Uint8Array.from(values, Number.isFinite),
    x: x ? Float64Array.from(x) : undefined,
  }
}
test('distances, angles and sections keep raw and anisotropic metric axes separate', () => {
  const points = [p(3, 4), p(0, 0), p(1, 0)]
  assert.equal(separation(...points), 5)
  near(angleAt(...points), 53.13010235)
  assert.equal(angleAt(p(0, 1, 1), p(0, 0), p(0, 1, -1)), 90)
  assert.throws(() => angleAt(p(0, 0), p(0, 0), p(2, 1)), /重合/)
  const px = geometry('distance', points, gridAxes({ column: 3 }))
  assert.equal(px.readings[0].value, 5)
  assert.equal(px.readings[0].unit, 'px')
  const cal = gridAxes({ column: 2, pitch: 1.5 })
  const mm = geometry('distance', points, cal)
  near(mm.readings[0].value, Math.sqrt(72))
  assert.equal(mm.readings[0].unit, 'mm')
  near(geometry('angle', points, cal).readings[0].value, 45)
  const xyz = geometry('space', [p(1, 2, 3), p(3, 5, -3)], { ...unit, unit: '原始单位' })
  assert.deepEqual(
    xyz.readings.map(m => m.value),
    [7, -6, 2, 3],
  )
})
test('polygon uses translated coordinates, allows concave areas and rejects crossings', () => {
  const points = [p(0, 0), p(4, 0), p(4, 4), p(2, 2), p(0, 4)]
  assert.equal(polygon(points).area, 12)
  assert.equal(polygon(points.map(q => p(q.x + 1e10, q.y - 1e10)).reverse()).area, 12)
  assert.equal(geometry('area', points, gridAxes({ column: 0.5, pitch: 0.25 })).readings[0].value, 1.5)
  assert.throws(() => polygon([p(0, 0), p(2, 3), p(2, 0), p(0, 3)]), /相交/)
  assert.throws(() => polygon([p(0, 0), p(0, 1), p(0, 2)]), /共线/)
})
test('line and circle fitting use perpendicular and radial residuals', () => {
  const arc = Array.from({ length: 101 }, (_, i) =>
    p(1e7 + 13 * Math.cos(i / 60), -1e8 + 13 * Math.sin(i / 60)),
  )
  const circle = fitCircle(arc)
  near(circle.radius, 13, 1e-7)
  near(circle.center.x, 1e7, 1e-7)
  near(circle.center.y, -1e8, 1e-7)
  near(circle.rms, 0)
  const vertical = fitLine([p(55, 1), p(55, 2), p(55, 3)])
  near(vertical.angle, 90)
  near(vertical.rms, 0)
  const line = fitLine([p(-3, 1), p(-3, -1), p(3, 1), p(3, -1)])
  near(line.rms, 1)
  near(line.pv, 2)
  assert.throws(() => fitCircle([p(1, 1), p(2, 2), p(3, 3)]), /共线/)
  assert.throws(() => fitLine([p(1, 1), p(1, 1)]), /重合/)
})
test('plane fitting accepts sloped and vertical surfaces at large world coordinates', () => {
  for (const [a, b] of [
    [2, 3],
    [-1, 0.25],
    [0, 0],
    [0, -7],
    [1000, 14],
  ]) {
    const samples = Array.from({ length: 100 }, (_, k) => {
      const i = k % 10,
        j = Math.floor(k / 10)
      return p(i + 1e8, j - 1e8, a * i + b * j + 1e9)
    })
    const fit = fitPlane(samples)
    const n = Math.hypot(1, a, b)
    near(fit.normal.x, -a / n)
    near(fit.normal.y, -b / n)
    near(fit.normal.z, 1 / n)
    near(fit.rms, 0, 1e-7)
  }
  const v = fitPlane([p(2, 0, 0), p(2, 1, 2), p(2, 1, 3), p(2, 3, 2)])
  near(v.normal.x, 1)
  const noisy = fitPlane([-1, 1].flatMap(x => [-1, 1].flatMap(y => [p(x, y, 0.2), p(x, y, -0.2)])))
  near(noisy.rms, 0.2)
  near(noisy.pv, 0.4)
  assert.throws(() => fitPlane([p(1, 1), p(2, 2), p(4, 4)]), /共线/)
})
test('plane box uses measured X, source lag, filtering and all samples, including across frame boundaries', async () => {
  const { engine, ds, settings } = await open(
    [0, 1].flatMap(frame => {
      const x = Array.from({ length: 12 }, (_, k) => (k % 4) ** 2)
      const z = x.map((u, k) => 2 * u + 3 * (frame * 3 + Math.floor(k / 4)) + 5)
      if (frame === 0) z[6] = NaN
      if (frame === 1) z[8] = 10000
      return [
        input(frame + '_R.tif', tiff({ width: 4, height: 3, values: z })),
        input(frame + '_X.tif', tiff({ width: 4, height: 3, values: x })),
      ]
    }),
  )
  settings.offset = 1
  settings.ceiling = 100
  settings.pitch = 4
  const box = { left: 0, right: 4, top: 0, bottom: 5 }
  const axes = spatialAxes(ds, settings, { x: 2, pitch: 3, z: 1 })
  const result = await planeInBox(engine, { box, settings, axes })
  assert.equal(result.count, 18)
  assert.equal(result.total, 20)
  near(result.rms, 0)
  near(result.normal.z, 1 / Math.sqrt(3))
  assert.ok(result.slab.resolved)
  near(result.slab.width, 0)
  for (const { line, col, raw } of result.slab.contacts) {
    assert.ok(line >= 0 && line < 5 && col >= 0 && col < 4)
    assert.deepEqual(raw, { x: col ** 2, y: line, z: 2 * col ** 2 + 3 * (line + 1) + 5 })
    assert.notEqual(line * 4 + col, 2)
    assert.notEqual(line * 4 + col, 16)
  }
  const other = spatialAxes(ds, settings, { x: 2, pitch: 3 })
  assert.equal(other.unit, '相对单位')
  assert.equal(other.y, 4)
  const incomplete = await planeInBox(engine, { box: { ...box, bottom: 6 }, settings, axes })
  assert.equal(incomplete.count, result.count)
  assert.equal(incomplete.total, 24)
})
test('two-point difference and extrema respect nonuniform and reversed abscissae', () => {
  const s = section([9, 7, 10, NaN, 12, 10], [15, 14.5, 13, 12, 9, 2])
  const r = sectionMeasure('difference', s, [1, 4])
  assert.deepEqual(
    r.readings.map(m => m.value),
    [-5.5, 5, Math.hypot(-5.5, 5)],
  )
  const scaled = sectionMeasure('extrema', s, [5, 0], { x: 2, z: 0.5 })
  assert.deepEqual(
    scaled.readings.slice(0, 2).map(m => m.value),
    [2.5, 11],
  )
  assert.equal(scaled.readings[0].unit, 'mm')
  assert.throws(() => sectionMeasure('difference', s, [0, 3]), /有效/)
  const unrelated = sectionMeasure('difference', section([2, 4]), [0, 1])
  assert.deepEqual(
    unrelated.readings.map(m => m.unit),
    ['px', '原始单位'],
  )
})
test('step uses valid plateau means in selection order, with disjoint spans only', () => {
  const s = section([11, NaN, 9, 1, 2, 4, 3])
  const r = sectionMeasure('step', s, [2, 0, 6, 4])
  assert.deepEqual(
    r.readings.map(m => m.value),
    [-7, 10, 3, 2, 3],
  )
  near(sectionMeasure('step', s, [4, 6, 0, 2], { z: 0.1 }).readings[0].value, 0.7)
  assert.throws(() => sectionMeasure('step', s, [0, 3, 3, 6]), /不重叠/)
})
test('half-height crossings interpolate over a sloped baseline, never across holes', () => {
  const s = section([10, 11, 4, 5, 14, 15], [0, 1, 2, 3, 4, 5])
  const r = sectionMeasure('groove', s, [5, 0])
  assert.deepEqual(
    r.readings.map(m => m.value),
    [2, -8, 1.5, 3.5, 2],
  )
  assert.deepEqual(r.guides.dots, [
    { x: 1.5, y: 7.5 },
    { x: 3.5, y: 9.5 },
  ])
  const peak = sectionMeasure('groove', section([1, 1, 6, 1, 1], [9, 8, 5, 2, 0]), [0, 4])
  assert.deepEqual(
    peak.readings.slice(0, 2).map(m => m.value),
    [3, 5],
  )
  assert.throws(() => sectionMeasure('groove', section([1, NaN, 4, 1]), [0, 3]), /缺测/)
  assert.throws(() => sectionMeasure('groove', section([1, 2, 3]), [0, 2]), /没有可测/)
})
test('a selected arc and line fit use all valid points in the selected range', () => {
  const arc = section([0, 3, 5, 3, 0], [-5, -4, 0, 4, 5])
  const a = sectionMeasure('arc', arc, [0, 4])
  near(a.readings[0].value, 5)
  near(a.readings[1].value, 0)
  const line = sectionMeasure('profileLine', section([9, 6, NaN, 0], [3, 2, 1, 0]), [0, 3], {
    x: 3,
    z: 1,
  })
  near(line.readings[0].value, 45)
  near(line.readings[1].value, 0)
  assert.equal(line.readings[1].unit, 'mm')
})
test('a folded sensor axis is kept in circle fits, but width requires a monotone axis', () => {
  const s = section([0, 4, 5, 4, 0, -4, -5, -4], [5, 3, 0, -3, -5, -3, 0, 3])
  const circle = sectionMeasure('arc', s, [0, 7])
  near(circle.readings[0].value, 5)
  assert.equal(circle.readings[0].unit, '原始单位')
  assert.ok(circle.guides.paths[0].every(p => Number.isFinite(p.x + p.y)))
  const width = sectionMeasure('groove', s, [0, 7])
  assert.equal(width.readings[0].unit, 'px')
})
test('three selected plane points define orientation without suggesting a form check', () => {
  const plane = geometry('plane', [p(0, 0), p(1, 0), p(0, 1, 1)], { ...unit, unit: '原始单位' })
  assert.deepEqual(
    plane.readings.filter(m => !m.extra).map(m => m.name),
    ['倾角', '有效点'],
  )
  near(plane.readings.find(m => m.name === '倾角').value, 45)
})

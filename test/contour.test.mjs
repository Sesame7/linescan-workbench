import test from 'node:test'
import assert from 'node:assert/strict'
import { open, input, npy } from './helpers.mjs'
import { coordinateTIFF } from '../scripts/map-sample.mjs'
import { contourScale, profileAction, profileSet } from '../scripts/extrusion.mjs'
import { comparator, teachContour, contourCsv, contourOptions } from '../app/contour.ts'
import { contourReference } from '../app/contour-reference.ts'
import { teach } from '../app/locate.ts'
import { sweep } from '../app/sweep.ts'
import { grade, contourColumn, contourDelta } from '../app/series.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { seriesCSV } from '../app/series-output.ts'
import { runGroup } from '../app/batch.ts'
import { suiteOf, targetsFor, execute } from '../app/suite.ts'
import { csvRows } from './process-browser.mjs'
const section = (z, x) => ({
  channel: 'height',
  line: 0,
  values: Float64Array.from(z),
  valid: Uint8Array.from(z, Number.isFinite),
  x: x && Float64Array.from(x),
})
const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, a + ' vs ' + b)
test('reference interpolation handles decreasing X, partial overlap, holes, units and signed extrema', () => {
  const c = contourCsv('\uFEFFx_mm,z_mm\r\n4,8\r\n2,4\r\n0,1\r\n')
  const actual = section([0, 16, 13, NaN, 5, 2, 0], [10, 8, 6, 4, 2, 0, -2])
  const compare = comparator(c, true, { x: 0.5, z: 0.5 }, 7)
  const r = compare(actual, 0, 0, true)
  assert.equal(r.count, 4)
  assert.equal(r.peak, 0.5)
  assert.deepEqual([r.low, r.high, r.bias, r.extreme], [0, 0.5, 0, 2])
  assert.deepEqual(r.guides.dots, [{ x: 2, y: 13 }])
  assert.equal(r.guides.paths.length, 3)
  const shifted = section([2, 5, 8, 12, 16], [0, 2, 4, 6, 8])
  assert.equal(comparator(c, true, { x: 0.5, z: 0.5 }, 5)(shifted, 0, 0).peak, 0)
  shifted.x[2] = 1
  assert.throws(() => comparator(c, true, { x: 0.5, z: 0.5 }, 5)(shifted, 0, 0), /折返/)
  assert.throws(() => comparator(c, true, { z: 1 }, 7), /标定/)
  assert.throws(() => compare(section([3, 4, 6], [0, 12, 16]), 0, 0), /重合/)
  const ref = teachContour(actual, [0, 2])
  assert.deepEqual(ref.x, [6, 8, 10])
  assert.throws(() => teachContour(actual, [1, 5]), /第 3 列/)
  assert.throws(() => comparator(ref, false, {}, 3), /实测 X/)
  const decimal = contourCsv('x_mm,z_mm\n0,0\n.2,1\n3e-1,3')
  assert.equal(
    comparator(decimal, false, { column: 0.1, z: 1 }, 4)(section([0, 0.5, 1, 3]), 0, 0).peak,
    0,
  )
})
test('reference format rejects invalid, nonmonotone, unsupported and ambiguous design data', () => {
  for (const a of [
    'x,y\n0,0\n1,1\n2,2',
    'x,z\n0,0\n1,1\n1,1',
    'column,z\n0,0\n1,1\n2,',
    'x_mm,z_mm\n1,1\n2,2\n3,Infinity',
    'column,z\n1,2\n3,2\n2,4',
    'x,z\n0,=NOW()\n1,1\n2,3',
    'x,z\n1,1\n2,2',
  ]) {
    assert.throws(() => contourCsv(a))
  }
  const r = contourCsv('column,z\n0,0\n1,1\n2,1')
  for (const extra of [
    { line: -1 },
    { end: 2 },
    { line: 0, end: 1 },
    { x: [1, 2, Infinity] },
    { center: 1 },
    { axis: 'fake' },
    { z: [1, null, 2] },
  ]) {
    assert.throws(() => contourOptions({ ...r, ...extra }))
  }
})
test('median reference uses actual observations only, with majority support and stable measured X', async () => {
  const values = Float32Array.of(1, 20, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3)
  const box = { left: 0, top: 0, right: 3, bottom: 5 }
  const get = async (data, moving = false) => {
    const triple = Float32Array.from(
      [...data].flatMap((v, i) => [(i % 3) + (moving ? i * 0.001 : 0), Math.floor(i / 3), v]),
    )
    const { engine, settings } = await open([input('fixed_xyz.tif', coordinateTIFF(3, 5, triple))])
    return contourReference(engine, { box, settings })
  }
  const ref = await get(values)
  assert.deepEqual(ref, { axis: 'x', center: false, line: 0, end: 5, x: [0, 1, 2], z: [1, 2, 3] })
  await assert.rejects(get(values, true), /同列/)
  values[1] = values[4] = NaN
  assert.deepEqual((await get(values)).z, [1, 2, 3])
  values[7] = NaN
  await assert.rejects(get(values), /第 1 列/)
})
test('shifted column reference retains the actual source column and the removed vertical offset', async () => {
  const source = [0, 0, 0, 0, 1, 5, 8, 2, 3, 0, 0, 0, 0]
  const move = source.map((_, i) => (source[i - 2] ?? 0) + 3 + (i === 8 ? -0.5 : 0))
  const { engine, settings } = await open([
    input('sample.npy', npy('<f4', [2, source.length], Float32Array.from([...source, ...move]))),
  ])
  const first = await engine.section(0, 'height', settings)
  const pins = [3, 9]
  const contour = { ...teachContour(first, pins), center: true }
  const spec = {
    channel: 'height',
    tool: 'contour',
    contour,
    pins,
    start: 0,
    end: 2,
    tracking: { pattern: teach(first, pins), radius: 3, minimum: 0.9 },
  }
  const s = await sweep(engine, { spec, settings, scale: { z: 2 } })
  assert.deepEqual([...s.offsets], [0, 2])
  assert.deepEqual(s.values.map(v => v[1]).slice(0, 3), [1, -1, 0])
  assert.equal(s.values[4][1], 6)
  assert.equal(contourColumn(s, 1, 'peak'), 8)
  assert.equal(contourDelta(s, 1), -1)
})
test('extrusion plan and batch separate two excursions, an isolated row, missing data, and pure vertical motion', async () => {
  const { engine, ds, index, settings } = await open([input('extrusion.zip', profileSet())], 1)
  const action = profileAction(),
    { spec, rule } = action
  const job = { spec, settings, scale: contourScale }
  const s = await sweep(engine, job)
  const g = grade(s, rule)
  assert.deepEqual(
    [g.events, g.shorts, g.gaps, g.over, g.brief, g.invalid],
    [[320, 689], [1337], [1000], 109, 1, 32],
  )
  close(g.max, 0.72, 2e-6)
  assert.equal(contourColumn(s, 320, 'peak'), 303)
  assert.equal(contourColumn(s, 689, 'upper'), 180)
  assert.ok(contourDelta(s, 320) < 0)
  assert.ok(contourDelta(s, 689) > 0)
  const rows = csvRows(await (await seriesCSV(ds, job, s, g)).text())
  assert.equal(rows[320].min_delta_column, '303')
  assert.equal(rows[320].status, '超上限')
  assert.equal(rows[320].reference_axis, 'mm')
  assert.equal(rows[320].subtract_median, '1')
  close(Number(rows[320].signed_peak_value), -0.72, 2e-6)
  assert.equal(rows[1000].value, '')
  const plan = makePlan(ds, settings, contourScale, action)
  const copy = readPlan(JSON.stringify(plan), ds)
  assert.deepEqual(copy.action, action)
  assert.throws(() => makePlan(ds, settings, {}, action), /标定/)
  assert.throws(
    () => makePlan(ds, settings, contourScale, { ...action, spec: { ...spec, tool: 'band' } }),
    /参考截面/,
  )
  const run = await execute(
    suiteOf('test', [{ name: 'shape', plan }]),
    targetsFor(ds, index, { id: 1 }, 'all', new Set()),
    job => runGroup(engine, job),
    () => {},
    0,
  )
  const [good, bad] = run.groups.map(g => g.items[0])
  assert.equal(good.status, 'ok')
  assert.deepEqual([bad.status, bad.line, bad.col], ['over', 320, 303])
})

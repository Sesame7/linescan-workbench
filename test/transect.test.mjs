import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pgm, input, open } from './helpers.mjs'
import { transect, location, nearest, pathCsv, pathScale } from '../app/transect.ts'
import { sectionMeasure } from '../app/profile-tools.ts'
const columns = 17,
  rows = 11
const data = () =>
  open(
    [31, 32, 34].flatMap(k => [
      input(
        k + '_gray.pgm',
        pgm(columns, rows, (x, y) => x + y),
      ),
      input(
        k + '_height.pgm',
        pgm(columns, rows, (x, y) => k + x + y * 3),
      ),
      input(
        k + '_x.pgm',
        pgm(columns, rows, x => 3 * x),
      ),
    ]),
  )
const run = ({ engine, settings }, a, b, opts = {}, channel = 'height', progress) =>
  transect(engine, { a, b, settings: { ...settings, ...opts }, channel }, progress)
const from = { line: 1, col: 9 },
  to = { line: 40, col: 9 }
test('longitudinal slice crosses sensor frames with an independent lag and keeps traceable missing rows', async () => {
  const d = await data(),
    s = await run(d, from, to, { offset: 2, scan: true, reverse: true, floor: 44 })
  assert.equal(s.values.length, 40)
  assert.equal(s.values[0], 49)
  for (let i = 0; i < s.values.length; i++) {
    const p = location(s, i)
    assert.deepEqual(p, { col: 9, line: i + 1 })
    assert.equal(nearest(s, p), i)
    const probe = await d.engine.probe(p, { ...d.settings, offset: 2, floor: 44 })
    assert.equal(s.valid[i], Number(!!probe.valid))
    assert.equal(s.values[i], probe.value ?? NaN)
    assert.equal(s.path.sourceX[i], probe.x ?? NaN)
  }
  assert.ok([...s.valid.slice(19, 30)].every(v => !v))
  assert.equal(pathScale(s.path, { pitch: 0.1 }), 0.1)
  const z = sectionMeasure('difference', s, [0, 3], { pitch: 0.1, z: 0.5 })
  assert.equal(z.readings[0].unit, 'mm')
  assert.ok(Math.abs(z.readings[0].value - 0.3) < 1e-10)
  assert.equal(z.readings[1].value, 4.5)
})
test('oblique paths are exactly reversible, including half steps. Height clipping never censors the image', async () => {
  const d = await data()
  for (const b of [
    { line: 8, col: 16 },
    { line: 19, col: 8 },
    { line: 0, col: 13 },
    { line: 42, col: 4 },
  ]) {
    const a = { line: 0, col: 0 }
    const forward = await run(d, a, b, { floor: 200, offset: -2 }, 'image')
    const back = await run(d, b, a, { reverse: true }, 'image')
    assert.deepEqual(forward.values, back.values.slice().reverse())
    assert.ok(forward.valid[0])
    for (let i = 0; i < forward.values.length; i++)
      assert.deepEqual(location(forward, i), location(back, forward.values.length - 1 - i))
  }
  const s = await run(d, { col: 0, line: 0 }, { col: 3, line: 4 })
  assert.deepEqual([...s.x], [0, 1.25, 2.5, 3.75, 5])
  const m = sectionMeasure('difference', s, [0, 4], { column: 2, z: 1 })
  assert.equal(m.readings[0].unit, 'px')
  assert.equal(m.readings[0].value, 5)
  assert.equal(m.readings.length, 2)
  const c = sectionMeasure('difference', s, [0, 4], { column: 2, pitch: 2, z: 0.5 })
  assert.equal(c.readings[0].value, 10)
  assert.equal(c.readings[2].value, 12.5)
})
test('projected distances, sensor X, source identities, negative lag and scale survive readback', async () => {
  const d = await data()
  const s = await run(d, to, { col: 0, line: 1 }, { offset: -2 })
  const cal = { column: 0.02, pitch: 0.15, z: 0.01 }
  const csv = pathCsv(s, d.ds, -2, cal)
  const next = await open([input('section.csv', csv)])
  assert.equal(next.ds.kind, 'profile')
  assert.deepEqual(next.ds.pathScale, cal)
  const t = await next.engine.section(0, 'height', next.settings)
  assert.equal(pathCsv(t, next.ds, 0, cal), csv)
  assert.deepEqual(t.x, s.x)
  assert.deepEqual(t.values, s.values)
  assert.deepEqual(t.valid, s.valid)
  assert.deepEqual(t.path.sourceX, s.path.sourceX)
  await assert.rejects(
    open([input('bad.csv', csv.replace('0,34,5,9,40,0,0', '0,34,5,9,40,0,2'))]),
    /不一致/,
  )
})
test('path position bounds and cancellation are validated before returning data', async () => {
  const d = await data()
  await assert.rejects(run(d, to, to), /采样/)
  await assert.rejects(run(d, from, { col: 99, line: 1 }), /范围/)
  await assert.rejects(
    run(d, from, to, {}, 'height', () => {
      throw new Error('cancelled')
    }),
    /cancelled/,
  )
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { assessPlane } from '../app/flatness.ts'
import { lineCount } from '../app/model.ts'
import { open, input, tiff } from './helpers.mjs'
import { evaluate } from '../app/batch.ts'
import { makePlan, readPlan } from '../app/plan.ts'
const scale = { column: 0.5, pitch: 0.25, z: 0.1 }
const make = (k = 0) =>
  input(
    k + '_R.tif',
    tiff({
      width: 15,
      height: 9,
      values: Array.from({ length: 135 }, (_, i) => 100 + (i === 67 && k === 0 ? 2 : 0)),
    }),
  )

const action = (ds, limit = 0.15, minValid = 100) => ({
  kind: 'flatness',
  spec: { box: { left: 0, right: ds.cols, top: 0, bottom: lineCount(ds) }, rule: { limit, minValid } },
})
test('flatness reads a complete plane, locates the supporting point and reports its measured value', async () => {
  const { engine, ds, settings } = await open([make(0), make(1)])
  const plan = makePlan(ds, settings, scale, action(ds))
  assert.equal(plan.unit, 'mm')
  assert.equal(plan.allLines, true)
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  const q = await evaluate(engine, plan, 1e5)
  assert.equal(q.status, 'over')
  assert.ok(Math.abs(q.mean - 0.2) < 1e-8)
  assert.deepEqual([q.line, q.col, q.frame, q.row], [4, 7, 0, 4])
  const lines = (await q.csv.text()).trim().split(/\r?\n/)
  assert.ok(lines.every(r => r.split(',').length === lines[0].split(',').length))
  assert.match(lines.at(-1), /slab_high,plane,grid,,,,,height,0,4,7,4,,7,4,102,/)
  assert.equal((await evaluate(engine, makePlan(ds, settings, scale, action(ds, 0.3)), 0)).status, 'ok')
  const skipped = await open([make(0), make(2)])
  const next = readPlan(JSON.stringify(plan), skipped.ds)
  assert.equal(next.action.spec.box.bottom, 27)
  const r = await evaluate(skipped.engine, next, 1e5)
  assert.equal(r.status, 'review')
  assert.equal(r.total, 405)
  assert.equal(r.valid, 270)
  assert.equal(r.note, '有效率不足')
  const loose = makePlan(skipped.ds, settings, scale, action(skipped.ds, 0.15, 60))
  assert.equal((await evaluate(skipped.engine, loose, 0)).status, 'over')
})
test('missing scale, incompatible layout, invalid coverage and tolerance cannot drive decisions', async () => {
  const { ds, settings } = await open([make()])
  const build = (a, s = scale) => makePlan(ds, settings, s, a)
  assert.throws(() => build(action(ds), { x: 1, z: 1 }), /完整的空间标定/)
  for (const limit of [0, -1, NaN, '1', null]) assert.throws(() => build(action(ds, limit)), /上限/)
  for (const min of [0, 101, NaN, '20']) assert.throws(() => build(action(ds, 1, min)), /有效率/)
  const one = action(ds)
  one.spec.box.right = 1
  assert.throws(() => build(one), /至少两行/)
  const plan = build(action(ds))
  assert.throws(() => readPlan(JSON.stringify({ ...plan, unit: 'px' }), ds), /标定/)
  assert.throws(() => readPlan(JSON.stringify({ ...plan, scale: {} }), ds), /标定/)
  assert.throws(() =>
    readPlan(JSON.stringify(plan), { ...ds, defaults: { ...ds.defaults, height: undefined } }),
  )
})
test('numerical uncertainty, an unstable normal, point limits and low coverage take priority over a nominal pass', () => {
  const assess = (parts, limit = 1) =>
    assessPlane(
      {
        count: 99,
        total: 100,
        slab: { resolved: true, width: 1, lower: 0.999999999, deviation: 0, ...parts },
      },
      { limit, minValid: 99 },
    )
  assert.equal(assess({}).status, 'ok')
  assert.equal(assess({}, 0.9999999995).status, 'review')
  assert.equal(assess({ resolved: false }, 2).status, 'review')
  assert.equal(assess({ deviation: 16 }, 2).status, 'review')
  assert.equal(assess({ deviation: 15 }, 0.9).status, 'over')
  for (const n of [3, 2000001])
    assert.equal(assessPlane({ count: n, total: n }, { limit: 2, minValid: 100 }).status, 'review')
})

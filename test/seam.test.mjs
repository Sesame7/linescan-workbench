import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { open, input } from './helpers.mjs'
import { seamOptions, seamProfile } from '../app/seam.ts'
import { sweep } from '../app/sweep.ts'
import { checkSpec, grade, interval, why } from '../app/series.ts'
import { readPlan } from '../app/plan.ts'
import { evaluate } from '../app/batch.ts'
import { seamSample, seamSuite, weldScale, weldSpec } from '../scripts/seam-sample.mjs'
const near = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) < tol, String(a) + ' != ' + b)
const triangle = x => Math.max(0, 2 - Math.abs(x))
const pins = [0, 20, 120, 140],
  measure = { level: 0.5, sign: 1 },
  mm = { x: 1, z: 1 }
function section({ slope = 0, sign = 1, profile = triangle, reverse = false } = {}) {
  const x = Float64Array.from({ length: 141 }, (_, k) => (reverse ? 70 - k : k - 70) * 0.1)
  return {
    channel: 'height',
    line: 0,
    valid: new Uint8Array(x.length).fill(1),
    x,
    values: x.map(u => 12 + slope * u + sign * profile(u) * Math.hypot(1, slope)),
  }
}
test('normal height, threshold width and clipped section integrals on both slopes and axis orientations', () => {
  for (const slope of [-0.75, 0, 0.75])
    for (const sign of [1, -1])
      for (const reverse of [false, true]) {
        const s = section({ slope, sign, reverse })
        const r = seamProfile(s, pins, { level: 0.55, sign }, mm, 0, true)
        const norm = Math.hypot(1, slope)
        near(r.height, 2)
        near(r.width, 2 * 1.45 * norm)
        near(r.area, 1.45 ** 2 * norm)
        near(r.center, 0)
        near(r.start, 55.5)
        near(r.end, 84.5)
        near(r.rms, 0)
        near(r.dip, 0)
        assert.equal(r.guides.paths.length, 2)
        assert.equal(r.guides.dots.length, 3)
      }
  const s = section()
  s.x = s.x.map(u => u * 2)
  s.values = s.values.map(v => 4 * v)
  const r = seamProfile(s, pins, measure, { x: 0.5, z: 0.25 })
  near(r.height, 2)
  near(r.area, 2.25)
  const p = seamProfile({ ...section(), x: undefined }, pins, measure, { column: 0.1, z: 1 }, 27)
  near(p.center, 9.7)
  near(p.width, 3)
})

test('interruptions, twin beads, invalid measurements, recesses and datum contamination stay distinct', () => {
  const inspect = s => seamProfile(s, pins, measure, mm)
  const none = inspect(section({ profile: () => 0 }))
  assert.deepEqual([none.width, none.runs, none.area], [0, 0, 0])
  assert.ok(Number.isNaN(none.center))
  const split = inspect(section({ profile: x => triangle(x + 2) + triangle(x - 2) }))
  assert.equal(split.runs, 2)
  assert.ok([split.width, split.center, split.start, split.end].every(Number.isNaN))
  near(split.area, 4.5)
  const toe = inspect(section({ profile: x => triangle(x) - 0.3 * triangle((x + 3) * 2) }))
  near(toe.dip, 0.6)
  const missing = section()
  missing.valid[62] = 0
  assert.throws(() => inspect(missing), /中间轮廓/)
  const few = section()
  few.valid.fill(0, 1, 20)
  assert.throws(() => inspect(few), /基面有效点/)
  const dirty = section()
  dirty.values[12] += 1
  assert.throws(() => inspect(dirty), /基面偏差/)
  const folded = section()
  folded.x[80] = folded.x[79]
  assert.throws(() => inspect(folded), /单调/)
  for (const spec of [
    { level: 0, sign: 1 },
    { level: 1, sign: 0 },
    { level: NaN, sign: -1 },
  ])
    assert.throws(() => seamOptions(spec), /方向|测宽/)
  assert.throws(() => seamProfile(section(), pins, measure, { column: 1, z: 1 }), /先标定/)
})

const file = input('weld.zip', zipSync(seamSample(), { level: 1 }))
const doc = JSON.parse(readFileSync('docs/plans/weld.lsw.json', 'utf8'))
test('all planted width, area, alignment, relief and continuity excursions return to the right source lines', async () => {
  const { engine, ds, settings } = await open([file], 1)
  const s = await sweep(engine, { settings, scale: weldScale, spec: weldSpec() })
  const expected = {
    width: [[64, 292], [580], [997]],
    height: [[174, 292], [], []],
    area: [[64, 174, 292, 580], [], [997]],
    dip: [[432], [], []],
    runs: [[292, 580], [], []],
    center: [[800], [292, 580], []],
  }
  for (const { plan: stored } of doc.tasks) {
    const plan = readPlan(JSON.stringify(stored), ds)
    const rule = plan.action.rule
    const g = grade(s, rule)
    assert.deepEqual([g.events, g.gaps, g.shorts], expected[rule.metric])
    const row = await evaluate(engine, plan, 0)
    assert.equal(row.status, 'over')
    assert.equal(row.valid, g.valid)
    assert.ok(row.col > 100 && row.col < 155)
    assert.equal(row.frame, 101 + Math.floor(row.line / 256))
    if (rule.metric === 'width') {
      assert.equal(interval(s, g, 292).end, 324)
      assert.equal(g.values[299], 0)
      assert.match(why(s, rule, 589), /多个凸起/)
    }
  }
})
test('a flat reference passes, while missing profiles or contaminated bands prevent a pass', async () => {
  for (const id of [0, 2]) {
    const { engine, ds, settings } = await open([file], id)
    const s = await sweep(engine, { settings, spec: weldSpec(), scale: weldScale })
    for (const { plan } of seamSuite(ds).tasks) {
      const g = grade(s, plan.action.rule)
      assert.equal(g.verdict, id ? '测量不完整' : '正常')
      if (id) {
        assert.deepEqual(g.gaps, [704, 940])
        assert.equal(g.invalid, 76)
        assert.match(why(s, g.rule, 724), /缺测/)
        assert.match(why(s, g.rule, 955), /基面偏差/)
      }
    }
    for (const patch of [
      { pins: [1, 3, 4, 9] },
      { pins: [5, 10, 2, 14] },
      { tool: 'step' },
      { channel: 'image' },
    ]) {
      assert.throws(() => checkSpec(ds, { ...weldSpec(), ...patch }))
    }
    const { plan } = doc.tasks[0]
    assert.throws(() => readPlan(JSON.stringify({ ...plan, scale: { column: 0.2 } }), ds), /标定/)
    assert.throws(
      () => readPlan(JSON.stringify({ ...plan, schema: 'linescan-workbench/plan-2' }), ds),
      /版本/,
    )
    await assert.rejects(sweep(engine, { settings, spec: weldSpec(), scale: { z: 0.1 } }), /标定/)
  }
})

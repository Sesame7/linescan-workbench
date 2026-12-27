import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { jointProfile } from '../app/joint.ts'
import { sweep } from '../app/sweep.ts'
import { grade, interval, seriesLocation, why } from '../app/series.ts'
import { readPlan } from '../app/plan.ts'
import { description } from '../app/batch-output.ts'
import { jointScale, jointSpec, jointSuite, jointSample } from '../scripts/joint-sample.mjs'

const pins = [5, 30, 90, 115],
  mm = { x: 1, z: 1 }
function sample({
  rot = 0,
  dir = 1,
  sign = 1,
  flush = 0.35,
  offset = 0,
  shape = x => Math.max(0, Math.min(1, (2 - Math.abs(x)) * 2)),
} = {}) {
  const x = new Float64Array(121),
    values = new Float64Array(121),
    valid = new Uint8Array(121).fill(1)
  for (let i = 0; i < x.length; i++) {
    const t = (i - 60) / 10,
      n = (t < 0 ? 0 : flush) - shape(t)
    // Rotate in the physical XZ plane before reversing either sensor axis.
    x[i] = offset + dir * (t * Math.cos(rot) - n * Math.sin(rot))
    values[i] = sign * (t * Math.sin(rot) + n * Math.cos(rot))
  }
  return { channel: 'height', values, x, valid }
}
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, a + ' versus ' + b)
test('panel gap and signed flush survive rotation, X reversal, sensor polarity and large origins', () => {
  for (const rot of [-0.16, 0, 0.18])
    for (const dir of [-1, 1])
      for (const sign of [-1, 1])
        for (const flush of [-0.33, 0.35]) {
          const s = sample({ rot, dir, sign, flush })
          const p = jointProfile(s, pins, { sign, level: 0.2 }, mm, 0, true)
          near(p.width, 3.8)
          near(p.flush, flush)
          near(p.rms, 0)
          near(p.angle, 0)
          near(p.start, 41)
          near(p.end, 79)
          assert.equal(p.guides.dots.length, 2)
          assert.equal(p.guides.paths.length, 3)
        }
  const shifted = jointProfile(sample({ rot: 0.04, offset: 1e8 }), pins, { sign: 1, level: 0.2 }, mm)
  near(shifted.width, 3.8, 1e-7)
  near(shifted.flush, 0.35, 1e-7)
})
test('an isolated dip, step, split groove, blank line and a folded axis cannot yield a panel gap', () => {
  const run = s => jointProfile(s, pins, { sign: 1, level: 0.2 }, mm)
  assert.throws(() => run(sample({ shape: () => 0 })), /未找到/)
  assert.throws(() => run(sample({ shape: x => (x === 0 ? 1 : 0) })), /有效采样不足/)
  assert.throws(
    () => run(sample({ shape: x => (Math.abs(x) < 2 && Math.abs(x) > 0.4 ? 1 : 0) })),
    /多处凹入/,
  )
  const bad = sample()
  bad.valid[61] = 0
  assert.throws(() => run(bad), /缺测/)
  bad.valid[61] = 1
  bad.x[62] = bad.x[61]
  assert.throws(() => run(bad), /不单调/)
  const dirty = sample()
  dirty.values[25] += 1
  assert.throws(() => run(dirty), /基面偏差/)
})
test('independent slopes report included angle and test both edges at their own depth', () => {
  const s = sample({ flush: 0 })
  const slope = 0.04
  for (let j = 0; j < s.values.length; j++)
    s.values[j] = Math.abs(s.x[j]) * slope + s.values[j] * Math.hypot(1, slope)
  const r = jointProfile(s, pins, { sign: 1, level: 0.45 }, mm, 0, true)
  near(r.width, 3.55)
  near(r.flush, 0)
  near(r.angle, (2 * Math.atan(slope) * 180) / Math.PI)
  near(r.guides.dots[0].x, 42.25)
  near(r.guides.dots[1].x, 77.75)
})
test('the same panel sweep reproduces known intervals across frame boundaries and excludes all ambiguous rows', async () => {
  const { engine, ds } = await open([input('joint.zip', zipSync(jointSample(), { level: 1 }))], 1)
  const tasks = jointSuite(ds).tasks
  const conditions = tasks.map(t => description(t.plan))
  assert.match(conditions[0], /^间隙 · .*2.9 – 3.5 mm/)
  assert.match(conditions[1], /^面差 · .*-0.25 – 0.25 mm/)
  assert.match(conditions[2], /基面夹角 · .*≤ 2 °/)
  const plan = readPlan(JSON.stringify(tasks[0].plan), ds)
  assert.deepEqual(plan.action.spec, jointSpec())
  const job = { spec: jointSpec(), settings: ds.defaults, scale: jointScale }
  const fail = await sweep(engine, job)
  const grades = tasks.map(({ plan }) => grade(fail, plan.action.rule))
  const events = g =>
    g.events.map(k => {
      const hit = interval(fail, g, k)
      return [hit.start, hit.end - 1]
    })
  assert.deepEqual(grades.map(events), [
    [
      [111, 145],
      [286, 332],
    ],
    [
      [201, 241],
      [358, 387],
    ],
    [[431, 475]],
  ])
  assert.deepEqual(grades[0].shorts, [489])
  const hit = seriesLocation(fail, 111, 'gap')
  near(hit.edgeColumns[1] - hit.edgeColumns[0], 38.5, 1e-4)
  const review = await sweep(await engine.select({ id: 2 }), job)
  const rule = tasks[0].plan.action.rule
  assert.deepEqual(grade(review, rule).gaps, [61, 198, 279, 370])
  assert.match(why(review, rule, 61), /缺测/)
  assert.match(why(review, rule, 198), /多处/)
  assert.match(why(review, rule, 279), /未找到/)
  assert.match(why(review, rule, 370), /基面偏差/)
  const standard = await sweep(await engine.select({ id: 0 }), job)
  assert.ok(tasks.every(({ plan }) => grade(standard, plan.action.rule).verdict === '正常'))
  await assert.rejects(sweep(engine, { ...job, scale: { z: 1 } }), /标定/)
})

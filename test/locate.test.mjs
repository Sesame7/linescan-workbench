import { test } from 'node:test'
import assert from 'node:assert/strict'
import { edgePair, teach, tracker } from '../app/locate.ts'
import { sweep } from '../app/sweep.ts'
import { grade } from '../app/series.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { seriesCSV } from '../app/series-output.ts'
import { input, open, pgm } from './helpers.mjs'
const strip = (values, x) => ({
  values: Float64Array.from(values),
  valid: new Uint8Array(values.length).fill(1),
  x,
})
const light = { polarity: 'light', level: null, contrast: 10 }
const rule = { metric: 'width', low: 2, high: 4, consecutive: 1, minValid: 100 }
test('edge calipers interpolate crossings, honor decreasing X, polarity and centroid', () => {
  const s = strip([10, 10, 40, 100, 70, 40, 10])
  const q = edgePair(s, 6, 0, light, 16)
  assert.equal(q.level, 55)
  assert.equal(q.left, 2.25)
  assert.equal(q.right, 4.5)
  assert.equal(q.first, 18.25)
  assert.equal(q.width, 2.25)
  assert.equal(q.centroid, 19.25)
  const dark = edgePair(strip([90, 90, 60, 0, 30, 60, 90], [20, 18, 15, 12, 9, 5, 3]), 0, 6, {
    polarity: 'dark',
    level: 45,
    contrast: 80,
  })
  assert.equal(dark.first, 14.25)
  assert.equal(dark.last, 7)
  assert.equal(dark.width, 7.25)
  assert.equal(dark.center, 10.625)
  assert.throws(() => edgePair(s, 0, 6, { ...light, contrast: 91 }), /对比度/)
  assert.throws(() => edgePair(s, 0, 4, light), /触边/)
  assert.throws(() => edgePair(strip([0, 20, 0, 20, 0]), 0, 4, light), /多个/)
  assert.throws(() => edgePair(strip([0, 20, 0], [0, 2, 1]), 0, 2, light), /单调/)
  s.valid[1] = 0
  assert.throws(() => edgePair(s, 0, 6, light), /缺测/)
})
test('original columns and calibrated width remain distinct in a translated stripe', async () => {
  const { engine, ds, settings } = await open([
    input(
      'laser.pgm',
      pgm(31, 6, (x, y) => (x >= 10 + y && x < 16 + y ? 225 : 25)),
    ),
  ])
  const spec = { channel: 'image', tool: 'edges', pins: [6, 25], start: 0, end: 6, edges: light }
  const job = { spec, settings, scale: { column: 0.5 } }
  const s = await sweep(engine, job),
    g = grade(s, rule)
  assert.equal(g.verdict, '正常')
  assert.deepEqual([...g.values], [3, 3, 3, 3, 3, 3])
  assert.equal(s.values[1][5], 8.75)
  assert.equal(s.values[2][5], 8.75)
  assert.equal(s.leftEdges[4], 13.5)
  const plan = makePlan(ds, settings, job.scale, { kind: 'series', rule, spec })
  assert.ok(plan.schema.endsWith('plan-2'))
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  const [header, first] = (await (await seriesCSV(ds, job, s, g)).text())
    .split('\r\n')
    .map(l => l.split(','))
  assert.equal(first[header.indexOf('edge_a_column')], '9.5')
  assert.equal(first[header.indexOf('edge_b_column')], '15.5')
  assert.equal(header.length, first.length)
  assert.throws(() => readPlan(JSON.stringify(plan).replace('"light"', '"weak"'), ds), /双边缘/)
})
test('teach once, follow either direction despite gain and offset, refuse gaps, flats or duplicate matches', async () => {
  const pulse = [11, 12, 14, 11, 24, 50, 75, 73, 49, 24, 9, 10, 11, 13, 10]
  const pins = [20, 34]
  const q = { radius: 17, minimum: 0.94, pattern: teach(strip(pulse), [0, 14]) }
  const match = tracker(q, 15)
  const shifted = new Array(56).fill(0)
  shifted.splice(10, 15, ...pulse.map(v => v * 1.9 - 2))
  const unique = match(strip(shifted), 20)
  assert.equal(unique.offset, -10)
  assert.ok(unique.score > 0.9999999)
  shifted.splice(35, 15, ...pulse)
  assert.match(match(strip(shifted), 20).issue, /多个/)
  assert.match(match(strip(new Array(56).fill(0)), 20).issue, /缺少/)
  assert.throws(() => teach(strip([1, 1, 1, 1, 1]), [0, 4]), /跟踪/)
  const dx = [-8, 0, 7, 14, 0, -14]
  const { engine, settings, ds } = await open([
    input(
      'track.pgm',
      pgm(55, 6, (x, y) => (y === 4 ? 1 : (pulse[x - 20 - dx[y]] ?? 10) * 2 + 3)),
    ),
  ])
  const spec = { channel: 'image', tool: 'band', tracking: q, pins, start: 0, end: 6 }
  const job = { spec, settings, scale: {} }
  const s = await sweep(engine, job)
  assert.deepEqual([...s.offsets], [-8, 0, 7, 14, NaN, -14])
  const rule = { metric: 'max', low: 150, high: 154, consecutive: 1, minValid: 90 }
  const g = grade(s, rule)
  assert.equal(g.invalid, 1)
  assert.equal(g.over, 0)
  assert.equal(g.mean, 153)
  const p = makePlan(ds, settings, {}, { kind: 'series', rule, spec })
  assert.deepEqual(readPlan(JSON.stringify(p), ds), p)
  const csv = (await (await seriesCSV(ds, job, s, g)).text()).split('\r\n').map(l => l.split(','))
  assert.equal(csv[1][csv[0].indexOf('shift_columns')], '-8')
  assert.equal(csv[5][csv[0].indexOf('shift_columns')], '')
  assert.equal(csv[1].length, csv[0].length)
  assert.throws(() => readPlan(JSON.stringify(p).replace('plan-2', 'plan-1'), ds), /版本/)
  for (const bound of [{ radius: 513 }, { minimum: 0 }, { pattern: null }, { pattern: [1, 0, 1, 0] }]) {
    const bad = structuredClone(p)
    Object.assign(bad.action.spec.tracking, bound)
    assert.throws(() => readPlan(JSON.stringify(bad), ds))
  }
})

test('one normalized groove template and a grayscale caliper distinguish four known strip conditions', async () => {
  const { Engine } = await import('../app/data.ts')
  const { stripWidth } = await import('../app/strip.ts')
  const e = new Engine(),
    index = await e.index([], false, false, false, true)
  assert.equal(index.groups.length, 4)
  const pins = [115, 173],
    scale = { column: 0.1, pitch: 0.1, z: 0.1 }
  let pattern, template
  for (const group of index.groups) {
    const ds = await e.open({ id: group.id }),
      settings = ds.defaults
    const { spec, rule } = stripWidth()
    const s = await sweep(e, { spec, settings, scale })
    const g = grade(s, rule)
    assert.equal(g.over, group.id === 2 ? 40 : 0)
    assert.equal(g.invalid, 0)
    assert.equal(g.min, 16)
    if (group.id === 2) assert.deepEqual(g.events, [180])
    pattern ??= teach(await e.section(384, 'height', settings), pins)
    template ??= JSON.stringify(
      makePlan(ds, settings, scale, {
        kind: 'series',
        rule: { ...rule, low: 3.19, high: 3.21 },
        spec: {
          channel: 'height',
          tool: 'groove',
          start: 0,
          end: 768,
          pins,
          tracking: { pattern, radius: 16, minimum: 0.9 },
        },
      }),
    )
    const saved = readPlan(template, ds)
    const t = await sweep(e, { spec: saved.action.spec, settings, scale })
    const r = grade(t, saved.action.rule)
    assert.equal(r.invalid, group.id === 3 ? 7 : 0)
    assert.equal(r.over, 0)
    assert.equal(r.mean, 3.2)
    for (let line = 0; line < 768; line++) {
      const dx =
        group.id === 3 ? Math.round(9 * Math.sin((2 * Math.PI * line) / 240)) : [0, 4, -3][group.id]
      if (group.id === 3 && line >= 400 && line < 407) assert.ok(Number.isNaN(t.offsets[line]))
      else assert.equal(t.offsets[line], dx || 0)
    }
  }
})

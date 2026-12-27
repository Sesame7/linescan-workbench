import { test } from 'node:test'
import assert from 'node:assert/strict'
import { open, pgm, input } from './helpers.mjs'
import { getRegion, regionPosition } from '../app/analysis.ts'
import { defaultPattern, checkPattern, gradePattern } from '../app/pattern.ts'
import { regionCSV } from '../app/region-output.ts'
import { csvRows } from './process-browser.mjs'
import { evaluate } from '../app/batch.ts'
import { description } from '../app/batch-output.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { stripFiles, stripWidth } from '../app/strip.ts'
import { sweep } from '../app/sweep.ts'
import { grade } from '../app/series.ts'
import { longitudinal } from '../app/line-fit.ts'
import { seriesCSV } from '../app/series-output.ts'

const ridges = (x, gap = false) =>
  gap && Math.floor(x / 48) === 7 ? 18 : Math.round(18 + 190 * Math.exp(-(((x % 48) - 24) ** 2) / 38))
const rule = { ...defaultPattern(false), count: 15, pitch: 48, tolerance: 5 }
const spec = {
  box: { left: 0, right: 720, top: 0, bottom: 48 },
  rule,
  channel: 'image',
  sampleBand: false,
}
test('repeat counts, explicit pitch and gap locations match an unbiased measurement and exported rows', async () => {
  for (const gap of [false, true]) {
    const { engine, settings, ds } = await open([
      input(
        'ridges.pgm',
        pgm(720, 48, x => ridges(x, gap)),
      ),
    ])
    const checked = checkPattern(ds, spec)
    const region = await getRegion(engine, { ...checked, along: false, settings })
    const g = gradePattern(region, rule)
    assert.equal(g.peaks.main.length, gap ? 14 : 15)
    assert.equal(g.peaks.pitch, 48)
    assert.equal(g.status, gap ? 'over' : 'ok')
    const action = { kind: 'pattern', spec }
    const p = makePlan(ds, settings, { column: 0.25 }, action)
    assert.equal(p.schema, 'linescan-workbench/plan-2')
    const summary = await evaluate(engine, p, 2e6)
    assert.equal(summary.status, g.status)
    const csv = regionCSV(region, g.peaks, ds, 0, undefined, settings, g, false, p.scale)
    assert.equal(await summary.csv.text(), csv)
    const rows = csvRows(csv).filter(v => v.review_spacing === '1')
    if (gap) {
      assert.deepEqual(g.where, { line: 24, col: 360 })
      assert.equal(summary.col, 360)
      assert.equal(rows.length, 1)
      assert.equal(rows[0].column, '408')
      assert.equal(rows[0].spacing_mm, '24')
      assert.equal(rows[0].deviation_percent, '100')
      assert.equal(gradePattern(region, defaultPattern(false)).status, 'review')
    } else {
      assert.equal(gradePattern(region, { ...rule, count: 14 }).status, 'over')
      assert.equal(gradePattern(region, { ...rule, pitch: 47, tolerance: 0 }).changes.length, 14)
      assert.equal(rows.length, 0)
    }
  }
})
test('inverted, reversed height signals map gaps back to the acquisition frame without flipping the sign', async () => {
  const { engine, ds, settings } = await open([
    input(
      'ridges_15_height.pgm',
      pgm(5, 720, (_, y) => 230 - ridges(y, true)),
    ),
  ])
  settings.reverse = true
  const start = {
    ...spec,
    channel: 'height',
    box: { top: 0, bottom: 720, left: 0, right: 5 },
    rule: { ...rule, inverted: true, along: true },
  }
  const plan = makePlan(ds, settings, { pitch: 0.2 }, { kind: 'pattern', spec: start })
  const q = readPlan(JSON.stringify(plan), ds)
  assert.equal(q.allLines, true)
  const summary = await evaluate(engine, q, 1e6)
  assert.equal(summary.status, 'over')
  assert.equal(summary.frame, 15)
  assert.equal(summary.row, 360)
  const rows = csvRows(await summary.csv.text())
  assert.equal(rows[0].row, '719')
  assert.equal(rows.at(-1).row, '0')
  assert.ok(Math.abs(Number(rows.find(v => v.review_spacing === '1').spacing_mm) - 19.2) < 1e-12)
  assert.deepEqual(regionPosition({ ...start, along: true, reversed: true }, 6), { line: 713, col: 2 })
})
test('malformed thresholds, masked locations and unstable periods cannot yield a pass', async () => {
  const { engine, ds, settings } = await open([
    input(
      'ridges.pgm',
      pgm(720, 48, x => ridges(x)),
    ),
  ])
  for (const field of [
    { count: 2 },
    { pitch: 0 },
    { tolerance: 100 },
    { inverted: 1 },
    { weak: 1.5 },
    { minValid: 101 },
    { along: undefined },
  ])
    assert.throws(() => checkPattern(ds, { ...spec, rule: { ...rule, ...field } }))
  assert.throws(() => checkPattern(ds, { ...spec, sampleBand: true }))
  const r = await getRegion(engine, { ...spec, settings })
  assert.equal(gradePattern({ ...r, valid: r.total - 1 }, rule).status, 'review')
  r.counts[56] = 0
  r.data[56] = NaN
  const g = gradePattern(r, rule)
  assert.equal(g.status, 'review')
  assert.equal(g.where.col, 56)
  assert.equal(g.peaks, undefined)
  r.counts[56] = 48
  r.data.fill(0)
  assert.equal(gradePattern(r, rule).status, 'review')
})
test('line deviation is invariant to rigid translation and tilt, preserves holes and uses at least 3 rows', () => {
  const x = Float64Array.from({ length: 26 }, (_, i) => 1e9 + 3 * i)
  x[4] = NaN
  x[12] = 0.1
  const r = longitudinal(x, i => i !== 12)
  assert.equal(r.slope, 3)
  assert.equal(r.intercept, 1e9)
  assert.ok(r.residuals.every((v, i) => (i === 4 || i === 12 ? Number.isNaN(v) : v === 0)))
  assert.ok(longitudinal(x, i => i < 2).residuals.every(Number.isNaN))
})
test('straightness residuals distinguish changes in centerline from width and rigid translation, with CSV and batch parity', async () => {
  const { engine } = await open(stripFiles())
  for (const id of [0, 1, 2, 3]) {
    const ds = await engine.open({ id })
    const { spec, rule } = stripWidth()
    const target = { ...rule, metric: 'center_residual', low: -0.5, high: 0.5 }
    const job = { spec, settings: ds.defaults, scale: { column: 0.1 } }
    const s = await sweep(engine, job)
    const g = grade(s, target)
    assert.equal(g.field.unit, 'mm')
    assert.equal(g.over, id === 3 ? 464 : 0)
    assert.ok(Math.abs(g.max - g.min - (id === 3 ? 1.965388260545959 : 0)) < 1e-8)
    const p = makePlan(ds, ds.defaults, job.scale, { kind: 'series', spec, rule: target })
    const item = await evaluate(engine, p, 2e6)
    const csv = await seriesCSV(ds, job, s, g)
    assert.equal(await csv.text(), await item.csv.text())
    assert.equal(item.over, g.over)
    const a = csvRows(await csv.text())[440]
    assert.ok(Math.abs(Number(a.center_value) - Number(a.fitted_value) - Number(a.value)) < 1e-10)
    assert.equal(Number(a.residual_pv), g.max - g.min)
    const m = grade(s, { ...target, metric: 'width' })
    assert.equal(m.values[20], 16)
  }
})

test('calibrated centre straightness uses full width with symmetric limits and reports the support lines', async () => {
  const { engine } = await open(stripFiles())
  const { spec, rule } = stripWidth()
  const target = { ...rule, metric: 'center_zone', low: -0.5, high: 0.5, consecutive: 1 }
  for (const id of [0, 1, 2, 3]) {
    const ds = await engine.open({ id })
    const job = { spec, settings: ds.defaults, scale: { column: 0.1, pitch: 0.1 } }
    const s = await sweep(engine, job)
    const g = grade(s, target)
    assert.equal(g.over, id === 3 ? 436 : 0)
    assert.ok(Math.abs(g.fit.zone.width - (id === 3 ? 1.8 : 0)) < 1e-12)
    assert.equal(g.minimumAt, id === 3 ? 168 : 0)
    assert.equal(g.maximumAt, id === 3 ? 48 : 0)
    assert.equal(grade(s, { ...target, low: -0.9, high: 0.9 }).verdict, '正常')
    assert.throws(() => grade(s, { ...target, low: 0 }))
    assert.throws(() => grade(s, { ...target, consecutive: 3 }))
    const action = { kind: 'series', spec, rule: target }
    const saved = makePlan(ds, job.settings, job.scale, action)
    const plan = readPlan(JSON.stringify(saved), ds)
    assert.ok(plan.schema.endsWith('plan-3'))
    assert.match(description(plan), /中心最小区域偏差 · 公差带宽 ≤ 1 mm/)
    for (const scale of [{ column: 0.1 }, { pitch: 0.1 }, {}])
      assert.throws(() => makePlan(ds, job.settings, scale, action))
    const batch = await evaluate(engine, plan, 3e6)
    assert.equal(batch.status, id === 3 ? 'over' : 'ok')
    assert.match(batch.note, /直线度/)
    assert.equal(await batch.csv.text(), await (await seriesCSV(ds, job, s, g)).text())
    const csv = csvRows(await batch.csv.text())
    assert.equal(+csv[0].zone_lower_line, g.minimumAt)
    assert.equal(+csv[0].zone_upper_line, g.maximumAt)
    assert.equal(+csv[0].zone_width, g.fit.zone.width)
    assert.equal(+csv[0].zone_tolerance, 1)
  }
})

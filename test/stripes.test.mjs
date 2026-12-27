import { test } from 'node:test'
import assert from 'node:assert/strict'
import { input, pgm, open, tiff } from './helpers.mjs'
import { inspectScan, standard } from '../app/inspection.ts'
import { inspectionCSV, findingPosition } from '../app/report.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { evaluate } from '../app/batch.ts'
import { ImageStripes } from '../app/stripes.ts'

const levels = (x, y) => {
  if (x < 2 || x === 31 || (x >= 20 && x <= 24)) return 0
  if (x === 5 || (x === 6 && y >= 4)) return 0
  if (x === 10 || (x === 13 && y > 4)) return 255
  if (x === 16) return 0
  if (x === 17) return 10
  return 65 + x + y
}
const stripes = r => r.findings.filter(f => f.band)
test('persistent columns need two flanks, sufficient rows, a narrow run and inclusive per-column support', async () => {
  const { engine, ds, settings } = await open([input('track.pgm', pgm(32, 40, levels))])
  const r = await inspectScan(engine, settings)
  assert.deepEqual(r.counts, { stripeDark: 1, stripeBright: 1 })
  const [bright, dark] = stripes(r).sort((a, b) => a.kind.localeCompare(b.kind))
  assert.deepEqual(bright.band, { first: 10, last: 10, hits: 40, rows: 40 })
  assert.deepEqual(dark.band, { first: 5, last: 6, hits: 36, rows: 40 })
  assert.equal(dark.score, 90)
  assert.equal(findingPosition(ds, r, dark), '列 5–6')
  const again = await inspectScan(engine, settings, { ...standard, stripe: 90.01 })
  assert.equal(stripes(again).find(f => f.kind === 'stripeDark').band.last, 5)
  const short = await open([input('track.pgm', pgm(32, 31, levels))])
  assert.equal(stripes(await inspectScan(short.engine, short.settings)).length, 0)
})
test('missing frames and clipped display values do not vote. The actual example uses the offset height address', async () => {
  const files = [11, 13].map(frame =>
    input(
      frame + '_R.tif',
      tiff({
        width: 20,
        height: 20,
        values: Array.from({ length: 400 }, (_, k) => {
          const x = k % 20
          if (x === 0 || x === 19 || x === 6 || x === 7 || (x >= 10 && x <= 14)) return -1
          if (x === 3) return 10000
          return frame + k
        }),
      }),
    ),
  )
  const { engine, ds, settings } = await open(files)
  const report = await inspectScan(engine, { ...settings, offset: -1, missing: -1, ceiling: 500 })
  const bands = stripes(report)
  assert.equal(bands.length, 1)
  assert.equal(bands[0].start, 1)
  assert.deepEqual(bands[0].band, { first: 6, last: 7, hits: 39, rows: 39 })
  const csv = inspectionCSV(ds, report)
    .trim()
    .split('\r\n')
    .map(row => row.split(','))
  assert.ok(csv.every(row => row.length === csv[0].length))
  const stripe = csv.find(row => row[0] === 'stripe')
  assert.deepEqual(stripe.slice(1, 9), ['height', '11', '0', '11', '0', '1', '1', 'stripeMissing'])
  assert.deepEqual(stripe.slice(-5), ['90', '39', '6', '7', '39'])
})
test('a masked pixel ends a run without providing a flank and inversion follows normalized light', () => {
  const image = new ImageStripes(10)
  for (let i = 0; i < 32; i++) {
    image.reset()
    image.sample(0, 0.5, i)
    image.sample(1, 0.5, i)
    image.sample(2, 1, i)
    image.sample(3, 0.5, i)
    image.reset()
    image.sample(5, 0.5, i)
    image.sample(6, 0.5, i)
    image.sample(7, 0.98, i)
    image.sample(8, 0.9, i)
    image.sample(9, 0.9, i)
    image.rows++
  }
  assert.deepEqual(Array.from(image.results(100)), [
    { line: 0, kind: 'stripeBright', band: { first: 7, last: 7, hits: 32, rows: 32 } },
  ])
})
test('old inspection plans retain their decisions while new batch summaries can navigate to the column', async () => {
  const { engine, ds, settings } = await open([input('track.pgm', pgm(32, 40, levels))])
  const action = { kind: 'inspection', criteria: { ...standard } }
  const run = async () =>
    evaluate(engine, readPlan(JSON.stringify(makePlan(ds, settings, {}, action)), ds), 1e6)
  const checked = await run()
  assert.equal(checked.status, 'review')
  assert.equal(checked.col, 5)
  assert.equal(checked.line, 0)
  assert.equal(checked.mean, 2)
  assert.match(await checked.csv.text(), /stripe,image,1,0,1,0,0,0,stripeDark/)
  for (const stripe of [49, 101, '90', true]) {
    action.criteria.stripe = stripe
    await assert.rejects(run(), /阈值/)
  }
  action.criteria.stripe = null
  assert.equal((await run()).status, 'ok')
  delete action.criteria.stripe
  assert.equal((await run()).status, 'ok')
})
test('regular sparse returns or alternating bright pixels are not isolated columns', async () => {
  const data = [
    input(
      '0001.pgm',
      pgm(20, 64, (x, y) => (x % 2 === 0 ? 0 : 120 + y)),
    ),
    input(
      '0001_R.tif',
      tiff({
        width: 20,
        height: 64,
        values: Array.from({ length: 1280 }, (_, k) => (k % 2 === 0 ? -1 : k)),
      }),
    ),
  ]
  const { engine, settings } = await open(data)
  const r = await inspectScan(engine, { ...settings, missing: -1 })
  assert.deepEqual(r.stripeRows, { image: 64, height: 64 })
  assert.deepEqual(stripes(r), [])
})

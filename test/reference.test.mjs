import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { inspectScan, position } from '../app/inspection.ts'
import { summarize } from '../app/report.ts'
import { sectionMeasure } from '../app/profile-tools.ts'
import { encoderPitch } from '../app/calibrate.ts'
import { peakGaps } from '../app/analysis.ts'
import { measurementCSV } from '../app/measurement-csv.ts'
import { regionCSV } from '../app/measure.ts'
import { geometry } from '../app/dimensions.ts'
import { gridAxes } from '../app/scale.ts'
import { input, open } from './helpers.mjs'

const e = new Engine()
const index = await e.index([], false, true)
const engine = await e.select({ id: 0 })
const ds = engine.active
const cal = { pitch: 0.1, column: 0.1, z: 0.1 }
test('the offline machined part exercises the normal PGM/PFM decoders and all planted anomalies', async () => {
  assert.equal(index.total, 47)
  assert.equal(ds.reference, true)
  assert.equal(ds.cols, 416)
  const r = await inspectScan(engine, ds.defaults)
  assert.deepEqual(
    r.findings.map(f => [f.channel, f.kind, f.start, f.end]),
    [
      ['height', 'missing', 64, 128],
      ['height', 'low', 205, 211],
      ['image', 'repeated', 330, 333],
      ['image', 'dark', 340, 350],
      ['image', 'soft', 832, 864],
      ['image', 'bright', 1220, 1227],
      ['image', 'duplicate', 1344, 1408],
      ['height', 'jump', 1360, 1361],
      ['height', 'jump', 1367, 1368],
    ],
  )
  assert.equal(r.findings[6].ref, 21)
  assert.equal(r.findings[7].score, 12)
  assert.equal(summarize(r, 'height').valid, 416 * (1536 - 64) - 6 * (416 - 8))
  assert.deepEqual(position(ds, r, 'image', 330), { frame: 6, row: 10 })
})
test('physical reference dimensions are reproducible on real decoded profiles', async () => {
  const s = await engine.section(768, 'height', ds.defaults)
  const groove = sectionMeasure('groove', s, [140, 276], cal)
  assert.equal(groove.readings[0].value, 8)
  assert.equal(groove.readings[1].value, -3)
  const step = sectionMeasure('step', s, [52, 74, 126, 144], cal)
  assert.equal(step.readings[0].value, 4)
  const arc = sectionMeasure('arc', await engine.section(1140, 'height', ds.defaults), [158, 258], cal)
  assert.ok(Math.abs(arc.readings[0].value - 6) < 1e-6)
  const csv = measurementCSV(
    'step',
    'profile',
    step,
    [52, 74, 126, 144].map(col => ({
      raw: { x: col, y: 768, z: s.values[col] },
      col,
      line: 768,
      channel: 'height',
    })),
    ds,
    ds.defaults,
    cal,
  )
    .trim()
    .split('\r\n')
    .map(row => row.split(','))
  assert.ok(csv.every(row => row.length === csv[0].length))
  assert.deepEqual(csv[1].slice(3, 6), ['台阶 ΔZ', '4', 'mm'])
  assert.deepEqual(csv.at(-1).slice(8, 12), ['13', '0', '144', '768'])
})
test('fixed-pitch encoder conversion agrees with scan-line measurement and fails safe without both axes', () => {
  const pitch = encoderPitch(200, 4000, 2)
  assert.equal(pitch, 0.1)
  const points = [
    { x: 3, y: 0, z: 0 },
    { x: 3, y: 10, z: 0 },
  ]
  const result = geometry('distance', points, gridAxes({ column: 0.2, pitch }))
  assert.deepEqual(
    result.readings.map(m => m.value),
    [1, 0, 1],
  )
  assert.equal(result.readings[0].unit, 'mm')
  assert.equal(geometry('distance', points, gridAxes({ pitch })).readings[0].unit, 'px')
})
test('spacing review excludes weak edges and annotates the second main peak in exported CSV', async () => {
  const peaks = { main: [3, 13, 26, 36], weak: [1, 39], score: 0.8, pitch: 10 }
  const gaps = peakGaps(peaks)
  assert.deepEqual(
    gaps.map(g => [g.from, g.to, g.gap, g.deviation, g.review]),
    [
      [3, 13, 10, 0, false],
      [13, 26, 13, 30, true],
      [26, 36, 10, 0, false],
    ],
  )
  const region = {
    along: true,
    reversed: true,
    box: { left: 1, right: 2, top: 5, bottom: 45 },
    data: new Float64Array(40).fill(2),
    counts: new Uint32Array(40).fill(1),
  }
  const csv = regionCSV(region, peaks, ds, 0)
  assert.match(csv.split('\r\n')[27], /^26,1,18,,2,1,main,.*10,13,30,1$/)
  const reloaded = await open([input('region.csv', csv)])
  assert.equal(reloaded.ds.ordinate, 'mean')
})
test('only an explicit built-in selection carries reference units', async () => {
  const ordinary = new Engine()
  await ordinary.index([input('模拟样件_01_gray.pgm', 'P2\n3 2\n63\n0 0 0 63 63 63\n')])
  const d = await ordinary.open({ id: 0 })
  assert.equal(d.reference, false)
  const report = await inspectScan(ordinary, d.defaults)
  assert.deepEqual(report.counts, { dark: 1, bright: 1 })
  assert.equal(report.frames[0].white, 63)
})

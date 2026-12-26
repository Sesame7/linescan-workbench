import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectScan, standard, position } from '../app/inspection.ts'
import { inspectionCSV, summarize, findingPosition } from '../app/report.ts'
import { input, pgm, tiff, open } from './helpers.mjs'

const find = (r, k) => r.findings.filter(f => f.kind === k)
const spans = (r, k) => find(r, k).map(f => [f.channel, f.start, f.end])
const scan = async (files, config = {}, criteria = {}) => {
  const { engine, ds, settings } = await open(files)
  const report = await inspectScan(engine, { ...settings, ...config }, { ...standard, ...criteria })
  return { ds, r: report }
}
test('frame numbers survive gaps, unreadable frames, nonadjacent duplicates and CSV export', async () => {
  const a = pgm(16, 4, (x, y) => 30 + x * y)
  const { ds, r } = await scan([
    input('im12.pgm', a),
    input('im15.pgm', a),
    input('im16.pgm', pgm(5, 5)),
    input('im17.pgm', 'invalid'),
  ])
  assert.deepEqual(spans(r, 'missing'), [['image', 4, 12]])
  assert.deepEqual(spans(r, 'unreadable'), [['image', 16, 24]])
  assert.deepEqual(spans(r, 'duplicate'), [['image', 12, 16]])
  assert.equal(find(r, 'duplicate')[0].ref, 12)
  assert.equal(summarize(r, 'image').received, 128)
  const csv = inspectionCSV(ds, r)
    .trim()
    .split('\r\n')
    .map(row => row.split(','))
  assert.ok(csv.every(row => row.length === csv[0].length))
  const dup = csv.find(row => row[0] === 'interval' && row[8] === 'duplicate')
  assert.deepEqual(dup.slice(2, 8), ['15', '0', '15', '3', '12', '15'])
  assert.equal(dup[11], '12')
  assert.equal(findingPosition(ds, r, find(r, 'missing')[0]), '帧 13 · 行 0 – 帧 14 · 行 3')
})
test('only exact textured repeats are marked across frame boundaries, constants are exposure findings', async () => {
  const { r } = await scan([
    input(
      'a1.pgm',
      pgm(64, 4, (x, y) => (y < 2 ? 0 : 30 + x + y)),
    ),
    input(
      'a2.pgm',
      pgm(64, 4, (x, y) => (y < 2 ? 33 + x : 255)),
    ),
  ])
  assert.deepEqual(spans(r, 'repeated'), [['image', 4, 6]])
  assert.deepEqual(spans(r, 'dark'), [['image', 0, 2]])
  assert.deepEqual(spans(r, 'bright'), [['image', 6, 8]])
  assert.equal(
    r.histogram.reduce((a, b) => a + b),
    512,
  )
  assert.equal(summarize(r, 'image').dark, 128)
  assert.equal(summarize(r, 'image').bright, 128)
})
test('a candidate fingerprint collision must be verified against every sample including X', async () => {
  const { r } = await scan(
    [1, 2, 3].flatMap(n => [
      input(
        n + '_gray.pgm',
        pgm(200, 2, (x, y) => 20 + y + (x === 1 ? n : 0)),
      ),
      input(
        n + '_R.pgm',
        pgm(200, 2, (x, y) => 30 + y + x),
      ),
      input(
        n + '_X.pgm',
        pgm(200, 2, x => x + (n === 2 ? 1 : 0)),
      ),
    ]),
  )
  assert.deepEqual(spans(r, 'duplicate'), [['height', 4, 6]])
  assert.equal(find(r, 'duplicate')[0].ref, 1)
})
test('many sparse frames can share every probe point without being mistaken for copies', async () => {
  const { r } = await scan(
    Array.from({ length: 75 }, (_, i) =>
      input(
        'scan' + i + '.pgm',
        pgm(100, 5, (x, y) => (x === 1 && y === 0 ? (i === 74 ? 40 : 30 + i) : 60)),
      ),
    ),
  )
  assert.equal(r.counts.duplicate, 1)
  assert.equal(find(r, 'duplicate')[0].ref, 10)
  assert.equal(find(r, 'duplicate')[0].start, 370)
})
test('lost X and a lagged partial tail map to physical height rows without shifting gray', async () => {
  const files = [4, 5, 6].flatMap(n => [
    input(
      n + '_gray.pgm',
      pgm(4, 3, (x, y) => 30 + n + y + x),
    ),
    input(
      n + '_R.pgm',
      pgm(4, 3, (x, y) => 50 + n + y + x),
    ),
    ...(n === 5
      ? []
      : [
          input(
            n + '_X.pgm',
            pgm(4, 3, x => x),
          ),
        ]),
  ])
  const { ds, r } = await scan(files, { offset: 2, reverse: true })
  assert.deepEqual(spans(r, 'noX'), [['height', 1, 4]])
  assert.deepEqual(spans(r, 'missing'), [['height', 7, 9]])
  assert.deepEqual(position(ds, r, 'height', 1), { frame: 5, row: 0 })
  assert.deepEqual(position(ds, r, 'height', 8), { frame: 7, row: 1 })
  assert.equal(summarize(r, 'height').valid, 16)
  assert.equal(summarize(r, 'height').total, 36)
  assert.equal(summarize(r, 'image').valid, 36)
  const { r: other } = await scan(files, { offset: -1 })
  assert.deepEqual(spans(other, 'missing'), [['height', 0, 1]])
  assert.deepEqual(spans(other, 'noX'), [['height', 4, 7]])
})
test('height discontinuity uses overlapping columns, coverage excludes sentinels before display filters', async () => {
  const r0 = Array.from({ length: 8 }, (_, i) => 100 + i)
  const r1 = r0.map(v => v + 1),
    r2 = r0.map(v => v + 50)
  const values = [...r0, ...r1, ...r2, ...Array(8).fill(-1), 12, ...Array(7).fill(NaN), ...r0]
  const { r } = await scan(
    [input('0_R.tif', tiff({ width: 8, height: 6, values }))],
    { missing: -1, floor: 101, ceiling: 140 },
    { jump: 3, coverage: 20 },
  )
  assert.deepEqual(spans(r, 'jump'), [['height', 2, 3]])
  assert.equal(find(r, 'jump')[0].score, 49)
  assert.deepEqual(spans(r, 'empty'), [['height', 3, 4]])
  assert.deepEqual(spans(r, 'low'), [['height', 4, 5]])
  assert.equal(summarize(r, 'height').valid, 33)
  assert.equal(summarize(r, 'height').kept, 22)
})
test('finite user white level enables checks for high bit depth images, gamma does not affect the result', async () => {
  const values = [0, 300, 1600, 4095, 4080, 4050, 4095, 4095]
  const { engine, settings } = await open([
    input('1_gray.tif', tiff({ width: 4, height: 2, bits: 16, kind: 1, values })),
  ])
  const r = await inspectScan(engine, settings)
  assert.equal(summarize(r, 'image').known, 0)
  settings.image.gamma = 0.7
  settings.image.high = 1000
  const r2 = await inspectScan(engine, settings, { ...standard, white: 4095 })
  assert.deepEqual(spans(r2, 'bright'), [['image', 1, 2]])
  assert.equal(summarize(r2, 'image').known, 8)
  await assert.rejects(inspectScan(engine, settings, { ...standard, white: 0 }), /阈值/)
})
test('localized texture loss is reported separately from exposure', async () => {
  const { r } = await scan([
    input(
      'texture.pgm',
      pgm(128, 80, (x, y) => (y >= 64 ? 40 + x : 40 + 100 * (x % 2) + y)),
    ),
  ])
  assert.deepEqual(spans(r, 'soft'), [['image', 64, 80]])
  assert.equal(find(r, 'bright').length + find(r, 'dark').length, 0)
})
test('progress and cancellation cover both channels', async () => {
  const { engine, settings } = await open([
    input('a_gray.pgm', pgm(128, 80)),
    input('a_R.pgm', pgm(128, 80)),
  ])
  const log = []
  await inspectScan(engine, settings, standard, (n, total) => log.push([n, total]))
  assert.deepEqual(log[0], [0, 160])
  assert.deepEqual(log.at(-1), [160, 160])
  await assert.rejects(
    inspectScan(engine, settings, standard, () => {
      throw Error('cancel')
    }),
    /cancel/,
  )
})

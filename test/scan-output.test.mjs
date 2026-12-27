import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { input, open, pgm, tiff } from './helpers.mjs'
import { csvRows } from './process-browser.mjs'
import { scanCSV, canScanCSV } from '../app/scan-output.ts'
import { extract } from '../app/extract.ts'
import { rejection } from '../app/model.ts'
import { inspectTiming, defaultTiming } from '../app/timing.ts'
const sample = async () => open([input('example.csv', await readFile('docs/samples/scan-table.csv'))])
const save = async (s, box) => await scanCSV(s.engine, { box, settings: s.settings, scale: {} })
const show = async b => await open([input('again.csv', b)])
const scale = {}
const box = { left: 1, right: 8, top: 1, bottom: 12 }

test('per-pixel CSV ties the clock to the gray line, preserves raw invalid height, offsets and independent dropouts', async () => {
  const s = await sample()
  Object.assign(s.settings, { offset: 2, reverse: true, scan: false })
  const data = await save(s, box)
  const rows = csvRows(await data.text())
  assert.equal(rows.length, 77)
  const p = rows[3 * 7 + 3]
  assert.deepEqual(
    [p.scan_line, p.column, p.source_line, p.source_column, p.gray_row, p.height_row].map(Number),
    [3, 3, 4, 4, 4, 6],
  )
  assert.deepEqual(
    [p.gray, p.z, p.x, p.timestamp_us, p.encoder, p.device_line].map(Number),
    [44, -999, 0.86, 1600, 116, 204],
  )
  assert.equal(+p.height_flags, rejection.invalid)
  assert.equal(+rows[13].gray_flags, rejection.absent)
  assert.equal(+rows[13].height_flags, 0)
  assert.equal(+rows.at(-1).height_flags, rejection.absent)
  const back = await show(data)
  const a = await back.engine.probe({ line: 3, col: 3 }, back.settings)
  assert.equal(a.value, -999)
  assert.equal(a.valid, false)
  assert.deepEqual(a.image, [44])
  assert.deepEqual(a.sensor, { encoder: 116, counter: 204, clock: 1600 })
  const image = await back.engine.layer(1, 'image')
  const depth = await back.engine.layer(1, 'height')
  assert.equal(image.absent[13], 1)
  assert.equal(depth.absent[13], 0)
  assert.equal(depth.absent.at(-1), 1)
  const t = await inspectTiming(back.engine, { spec: { ...defaultTiming(), native: 'us' }, bytes: 0 })
  assert.equal(t.records, 11)
  assert.equal(t.bad, 0)
  const npz = await extract(s.engine, { box, settings: s.settings, scale })
  const part = await open([input('selection.npz', npz)])
  const sub = await save(part, { left: 0, top: 0, right: 7, bottom: 11 })
  assert.equal(await sub.text(), await data.text())
})

test('native row mapping spans frame boundaries and preserves missing X or a filter reason', async () => {
  const s = await open(
    [7, 8, 9].flatMap(n => [
      input(
        `line_${n}.pgm`,
        pgm(3, 2, (_, y) => n + y),
      ),
      input(`line_${n}_R.tif`, tiff({ width: 3, values: [n, n, n, n, n + 2, n] })),
      ...(n === 8 ? [] : [input(`line_${n}_X.tif`, tiff({ width: 3, values: [-2, -1, 0, -2, -1, 0] }))]),
    ]),
  )
  Object.assign(s.settings, { offset: 1, reverse: true, floor: 8 })
  const file = await save(s, { left: 0, top: 0, right: 3, bottom: 6 })
  const a = csvRows(await file.text())
  assert.deepEqual(
    [a[3].gray_frame, a[3].gray_row, a[3].height_frame, a[3].height_row].map(Number),
    [7, 1, 8, 0],
  )
  assert.equal(+a[0].height_flags, rejection.range)
  assert.equal(+a[3].height_flags, rejection.x)
  assert.equal(a[3].x, '')
  assert.equal(a[0].x, '-2')
  const r = await show(file)
  assert.equal((await r.engine.probe({ line: 0, col: 0 }, r.settings)).valid, false)
  assert.equal((await r.engine.probe({ line: 0, col: 1 }, r.settings)).valid, true)
  assert.equal((await r.engine.probe({ line: 1, col: 2 }, r.settings)).valid, false)
})
test('XYZ including zero and negative coordinates, scalar-only data and validated status fields', async () => {
  const small = { top: 0, bottom: 2, left: 0, right: 2 }
  for (const data of [
    'scan_line,column,z,x,y\n0,0,0,0,0\n0,1,-3,-1,-2\n1,1,3,4,5',
    'scan_line,column,gray,time_ticks\n0,1,18,1\n1,0,12,5',
    'scan_line,column,z,device_line\n0,0,7,10\n1,1,8,12',
  ]) {
    const a = await show(data),
      b = await show(await save(a, small))
    assert.equal(b.ds.kind, a.ds.kind)
    assert.deepEqual(b.ds.embedded, a.ds.embedded)
    for (const at of [
      { line: 0, col: 0 },
      { line: 0, col: 1 },
      { line: 1, col: 1 },
    ])
      assert.deepEqual(await b.engine.probe(at, b.settings), await a.engine.probe(at, a.settings))
  }
  await assert.rejects(show('line,col,z,height_flags\n0,0,42,32'), /原因码/)
  await assert.rejects(show('line,col,z,gray_flags\n0,0,42,0'), /歧义/)
  await assert.rejects(show('line,col,z,height_flags,valid\n0,0,42,1,1'), /歧义/)
  const s = await sample()
  assert.equal(canScanCSV(s.ds, box), true)
  assert.equal(canScanCSV(s.ds, { ...box, right: 1e6 }), false)
  assert.equal(canScanCSV({ ...s.ds, defaults: { image: { rgb: true } } }, box), false)
})

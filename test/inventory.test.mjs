import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { inventory } from '../app/inventory.ts'
import { extract } from '../app/extract.ts'
import { stack } from './tiff-fixture.mjs'
import { open, input, pgm, tiff } from './helpers.mjs'
import { csvRows } from './process-browser.mjs'

async function read(engine, verify = true, current) {
  const { csv, counts } = await inventory(engine, { verify, current })
  const rows = csvRows(await csv.text())
  assert.equal(
    rows.length,
    Object.values(counts).reduce((a, b) => a + b),
  )
  return { rows, counts }
}

test('directory inventory differentiates a gap, channel, bad payload, mismatched dimensions and ignored metadata', async () => {
  const files = [
    input('foo_1.pgm', pgm(2, 2)),
    input('foo_1_R.tif', tiff({})),
    input('foo_2_R.tif', 'broken'),
    input('foo_5.pgm', pgm(3, 2)),
    input('skipped.csv', 'old output'),
    input('foo_6.pgm', ''),
    input('radar-in.txt', '1 2 3'),
    input('foo.xyz.md', 'text'),
    input('orphan.timing.csv', 'a'),
    input('bad.zip', 'x'),
  ]
  const { engine, ds } = await open(files)
  const quick = await read(engine, false)
  assert.deepEqual(quick.counts, { indexed: 4, read: 0, check: 0, missing: 3, skipped: 5, failed: 1 })
  assert.equal(quick.rows.filter(r => r.reason === 'metadata').length, 2)
  assert.equal(quick.rows.find(r => r.path === 'orphan.timing.csv').reason, 'unmatched_timing')
  assert.ok(quick.rows.find(r => r.reason === 'empty_file'))
  const { counts, rows } = await read(engine)
  assert.deepEqual(counts, { indexed: 0, read: 2, check: 0, missing: 3, skipped: 5, failed: 3 })
  const gaps = rows.filter(r => r.status === 'missing')
  assert.deepEqual(
    gaps.map(r => [r.role, r.frame, r.last_frame]),
    [
      ['image', '2', '2'],
      ['frame', '3', '4'],
      ['height', '5', '5'],
    ],
  )
  assert.match(rows.find(r => r.path === 'foo_5.pgm').detail, /尺寸/)
  assert.equal(rows.find(r => r.path === 'foo_2_R.tif').status, 'failed')
  assert.equal(engine.active, ds)
  assert.deepEqual([...(await engine.layer(1, 'image')).data], [0, 1, 2, 3])
  await assert.rejects(
    () =>
      inventory(engine, { verify: true }, () => {
        throw Error('stop')
      }),
    /stop/,
  )
})

test('names alone never hide a missing last gray frame, and members retain archive provenance', async () => {
  const zip = zipSync({
    'out/LR-2D/132~2024-3-1_1_2_3.pgm': pgm(2, 2),
    'out/LR-3D/132_R.tiff': new Uint8Array(tiff({})),
    'out/LR-3D/133_R.tiff': new Uint8Array(tiff({})),
    '../outside.pgm': pgm(2, 2),
  })
  const { engine } = await open([input('lr-out-132-133.zip', zip), input('=SUM(1).pgm', pgm(2, 2))])
  const { counts, rows } = await read(engine)
  assert.equal(counts.missing, 1)
  assert.equal(rows.find(r => r.status === 'missing').frame, '133')
  assert.equal(rows.filter(r => r.archive === 'lr-out-132-133.zip').length, 4)
  assert.ok(rows.find(r => r.path === "'=SUM(1).pgm"))
  assert.ok(!rows.some(r => r.path.includes('..') || r.purpose === 'depth_tail'))
})

test('a failed pair keeps its healthy component and does not block the next group', async () => {
  const { engine } = await open([
    input('a.pgm', pgm(2, 2)),
    input('b.pgm', pgm(2, 2)),
    input('b_R.tif', tiff({ width: 1, height: 4 })),
    input('c.pgm', pgm(2, 2)),
    input('c_mask.pgm', pgm(3, 3)),
  ])
  const { rows } = await read(engine)
  assert.equal(rows.filter(r => r.reason === 'read_separately').length, 2)
  assert.equal(rows.filter(r => r.reason === 'open_group').length, 1)
  assert.equal(rows.find(r => r.role === 'mask').status, 'failed')
  assert.equal(rows.find(r => r.path === 'c.pgm').status, 'read')
})

test('whole TIFF stack and RAW layout are checked without inheriting a solo frame', async () => {
  const { engine } = await open([
    input('stack.tiff', stack({ big: true })),
    input('pixels.raw', new Uint8Array(8)),
  ])
  const { rows } = await read(engine)
  assert.equal(rows.find(r => r.path === 'stack.tiff').lines, '9')
  const raw = rows.find(r => r.path === 'pixels.raw')
  assert.equal(raw.reason, 'raw_layout_required')
  const current = {
    id: Number(raw.group_index) - 1,
    raw: { cols: 2, format: 'u1', little: true, mode: 'image', stride: 0, skip: 0 },
  }
  const all = await read(engine, true, current)
  assert.equal(all.rows.find(r => r.path === 'pixels.raw').lines, '4')
  assert.equal(all.counts.read, 2)
})

test('archive cuts, timing and point counts retain independent roles', async () => {
  const { engine, settings } = await open([
    input('scan12.pgm', pgm(8, 5)),
    input('scan13.pgm', pgm(8, 5)),
    input('scan.timing.csv', 'frame,row,timestamp_ns,encoder\n12,0,1000,1\n12,1,1200,2\n12,2,1300,3'),
  ])
  const { rows } = await read(engine)
  assert.equal(rows.find(r => r.role === 'timing').lines, '3')
  const cut = await extract(engine, {
    box: { top: 2, bottom: 9, left: 1, right: 5 },
    settings,
    scale: {},
  })
  const next = new Engine()
  await next.index([input('crop.npz', cut), input('cloud.xyz', '0 1 2\n1 2 3\n2 3 4\n')])
  const result = await read(next)
  assert.equal(result.rows.find(r => r.role === 'cut').lines, '7')
  assert.equal(result.rows.find(r => r.role === 'points').valid_points, '3')
})

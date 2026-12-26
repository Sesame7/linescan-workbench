import { test } from 'node:test'
import assert from 'node:assert/strict'
import { refine, matchComponent } from '../app/refine.ts'
import { refineJob, originalMembers } from '../app/refinement.ts'
import { partsCSV } from '../app/process-output.ts'
import { defaults, processPoints } from '../app/processing.ts'
import { cloudAxes } from '../app/scale.ts'
import { Engine } from '../app/data.ts'
import { pgm, input } from './helpers.mjs'

test('source refinement recovers edges and a narrow missed peak, with a fixed datum and frame offset', async () => {
  const engine = new Engine()
  const shape = (x, y) => (x === 7 && y === 9 ? 35 : x >= 5 && x <= 12 && y >= 7 && y <= 14 ? 20 : 10)
  const files = [1, 2].flatMap(n => [
    input(`panel_${n}.pgm`, pgm(20, 10)),
    input(
      `panel_${n}_R.pgm`,
      pgm(20, 10, (x, y) => shape(x, y + 10 * (n - 1) - 1)),
    ),
  ])
  await engine.index(files)
  const ds = await engine.open({ id: 0 })
  const settings = { ...ds.defaults, step: 3, pitch: 2, offset: 1, reverse: true }
  const xyz = [],
    origin = []
  for (let y = 0; y < 19; y += 2)
    for (let x = 0; x < 20; x += 2) {
      xyz.push(x * 3, y * 2, shape(x, y))
      origin.push(x, y)
    }
  const area = { left: 0, right: 20, top: 0, bottom: 19 }
  const cloud = { xyz: Float64Array.from(xyz), origin: Uint32Array.from(origin), step: 2, sampled: 100 }
  const params = { ...defaults(true), neighbors: 0, offset: 1, tolerance: 0.05, minimum: 3 }
  const result = await processPoints({
    xyz: cloud.xyz,
    grid: { origin: cloud.origin, area, step: 2 },
    params,
    axes: cloudAxes(ds, settings, { column: 1, pitch: 1, z: 1 }),
  })
  const part = result.parts[0]
  assert.deepEqual([part.length, part.width, part.height, part.count], [6, 6, 10, 16])
  const job = refineJob(cloud, area, result, params, settings, part)
  const raw = await refine(engine, job)
  const p = raw.part
  assert.deepEqual([p.length, p.width, p.height, p.count, p.trimmedHeight], [7, 7, 25, 64, 10])
  assert.equal(raw.matched, 16)
  assert.deepEqual(raw.peak, { col: 7, line: 9, x: 21, y: 18, z: 35 })
  const members = originalMembers(raw)
  assert.equal(members.length, 128)
  for (let i = 0; i < 64; i++)
    assert.deepEqual([...members.subarray(i * 2, i * 2 + 2)], [5 + (i % 8), 7 + Math.floor(i / 8)])
  const [header, row] = partsCSV(result, { ds, settings, source: cloud, area }, new Map([[1, raw]]))
    .trim()
    .split('\r\n')
    .map(r => r.split(','))
  assert.equal(header.length, row.length)
  const r = Object.fromEntries(header.map((h, i) => [h, row[i]]))
  assert.deepEqual(
    [r.resolution, r.sampling_step, r.preview_step, r.count, r.preview_count],
    ['original', '1', '2', '64', '16'],
  )
  assert.deepEqual(
    [r.peak_frame, r.peak_row, r.peak_column, r.peak_scan_line, r.peak_input_z],
    ['2', '0', '7', '9', '35'],
  )
  assert.deepEqual([result.parts[0].count, cloud.xyz[2]], [16, 10])
  await assert.rejects(
    refine(engine, job, () => {
      throw Error('cancel')
    }),
    /cancel/,
  )
})

test('unordered points are matched by the finite source index after filtering and repartitioning', async () => {
  const engine = new Engine()
  const xyz = [0, 0, -1],
    ids = [],
    preview = []
  // Small foreground and a distant, more populous component. Rank changes at full resolution.
  for (let y = 0; y < 6; y++)
    for (let x = 0; x < 6; x++) {
      if ((x + y) % 2 === 0) {
        ids.push(xyz.length / 3)
        preview.push(x, y, 4)
      }
      xyz.push(x, y, 4)
    }
  for (let y = 0; y < 10; y++)
    for (let x = 0; x < 10; x++) {
      if (x < 4 && y < 4) {
        ids.push(xyz.length / 3)
        preview.push(x + 30, y, 9)
      }
      xyz.push(x + 30, y, 9)
    }
  engine.points = { xyz: Float64Array.from(xyz) }
  engine.active = { kind: 'points' }
  const params = { ...defaults(false), direction: 'objects', radius: 1.5, neighbors: 0 }
  const settings = { floor: 0, ceiling: null, missing: null }
  const c = { xyz: Float64Array.from(preview), sourceIds: Uint32Array.from(ids), step: 4 }
  const result = await processPoints({
    xyz: c.xyz,
    params,
    axes: { x: 1, y: 1, z: 1, unit: '原始单位' },
  })
  const job = refineJob(c, {}, result, params, settings, result.parts[0])
  const raw = await refine(engine, job)
  assert.deepEqual(
    [raw.part.id, raw.part.count, raw.input, raw.matched, raw.peak.index],
    [1, 36, 136, 18, 1],
  )
  assert.equal(raw.foreign, 0)
  assert.equal(raw.mask, undefined)
})

test('ties and truncated scopes cannot claim a match, merges and fragments remain visible', () => {
  const sites = Uint32Array.of(2, 3, 4, 5, 6, 7)
  const j = { sites, labels: Uint32Array.of(1, 3, 3, 3, 3, 4), count: 4, target: 3 }
  assert.throws(() => matchComponent(j, sites, Int32Array.of(1, 2, 1, 1, 2, 0), 2), /主区域/)
  assert.deepEqual(matchComponent(j, sites, Int32Array.of(1, 1, 1, 1, 2, 1), 2), {
    id: 1,
    matched: 3,
    foreign: 2,
    fragments: 1,
  })
  const area = { left: 0, right: 20000, top: 0, bottom: 20000 }
  assert.throws(
    () =>
      refineJob(
        { step: 30 },
        area,
        {},
        {},
        {},
        { source: { left: 0, right: 19999, first: 0, last: 19999 } },
      ),
    /2400/,
  )
})

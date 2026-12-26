import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slice } from '../app/slice.ts'
import { open, input } from './helpers.mjs'
const settings = { floor: null, ceiling: null, missing: null }
const job = { normal: 1, settings, mesh: false, exportCSV: true }
test('measured slab includes closed boundaries and omits fillers even when imported mesh vertices are edited', async () => {
  const xyz = Float64Array.of(1, 3, -1, 2, 4, 7, 3, 5, 15, 4, 6, 16)
  const p = {
    xyz,
    mesh: { edits: { raw: Float64Array.of(-1, 4, NaN, 16), codes: Uint8Array.of(0, 1, 2, 0) } },
  }
  const s = await slice(p, { ...job, center: 4, thickness: 2 })
  assert.deepEqual([...s.ids], [0, 1])
  assert.deepEqual([...s.xyz], [1, 3, -1, 2, 4, 4])
  assert.equal(s.total, 2)
  assert.match(await s.csv.text(), /1,0,2,4,4,measured_point,Y,4,2/)
  const filtered = await slice(p, {
    ...job,
    normal: 2,
    settings: { ...settings, missing: -1 },
    center: 4,
    thickness: 10,
  })
  assert.equal(filtered.total, 1)
  assert.equal(filtered.min, 4)
  assert.equal(filtered.max, 16)
  assert.equal((await slice(p, { ...job, center: 50 })).total, 0)
  await assert.rejects(slice(p, { ...job, thickness: -1 }), /厚度/)
  await assert.rejects(slice(p, { ...job, normal: 3 }), /索引/)
})
test('triangle section uses original face identity, linear interpolation and no segments through missing faces', async () => {
  const obj = 'v 0 0 0\nv 2 0 1\nv 2 4 5\nv 0 4 4\nf 1 2 3 4'
  const { engine } = await open([input('ramp.obj', obj)])
  const s = await slice(engine.points, { ...job, mesh: true })
  assert.equal(s.center, 2)
  assert.equal(s.total, 2)
  assert.deepEqual([...s.ids], [0, 1])
  for (let j = 0; j < 12; j += 3) {
    const [x, y, z] = s.xyz.slice(j, j + 3)
    assert.equal(y, 2)
    assert.equal(z, x / 2 + y)
  }
  assert.equal((await s.csv.text()).trim().split('\n').length, 5)
  assert.match(await s.csv.text(), /mesh_intersection,Y,2,0/)
  const f = await slice(engine.points, { ...job, mesh: true, settings: { ...settings, floor: 0.1 } })
  assert.equal(f.total, 0)
  const g = await slice(engine.points, { ...job, mesh: true, normal: 0, center: 2 })
  assert.equal(g.total, 1)
})
test('display decimation is deterministic and CSV export still contains every measured point', async () => {
  const n = 130001
  const p = {
    xyz: Float64Array.from({ length: 3 * n }, (_, i) => (i % 3 === 1 ? 9 : Math.floor(i / 3))),
  }
  const s = await slice(p, { ...job, center: 9 })
  assert.equal(s.total, n)
  assert.equal(s.ids.length, Math.ceil(n / 4))
  assert.equal(s.ids.at(-1), 130000)
  assert.ok(s.ids.every((id, i) => id === 4 * i))
  const csv = await s.csv.text()
  assert.equal(csv.trim().split('\n').length, n + 1)
  assert.match(csv, /129999,0,129999,9,129999,measured_point/)
  await assert.rejects(
    slice(p, job, () => {
      throw new Error('cancel')
    }),
    /cancel/,
  )
})

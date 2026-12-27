import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, zipSync } from 'fflate'
import { input, open, npy } from './helpers.mjs'
import { coordinateTIFF, flange, flangeAt } from '../scripts/map-sample.mjs'
import { makeCloud } from '../app/cloud.ts'
import { makeMesh, defaultMesh } from '../app/mesh.ts'
import { spatialAxes, cloudAxes } from '../app/scale.ts'
import { planeInBox } from '../app/plane.ts'
import { sectionCSV } from '../app/measure.ts'
import { transect, pathCsv } from '../app/transect.ts'
import { layout, compatible } from '../app/source-layout.ts'
import { extract } from '../app/extract.ts'
import { plyBlob } from '../app/ply-output.ts'
import { ply } from '../app/points.ts'

const sample = [0, 0, 0, 2, 5, -3, -4, 7, 12, 9, NaN, 6, 3, 4, 8, 2, 4, 0]
const box = { left: 0, top: 0, right: 3, bottom: 2 }
test('TIFF XYZ maps are explicit, support both endians and keep zero/negative coordinates by default', async () => {
  for (const bits of [32, 64])
    for (const little of [true, false]) {
      const file = coordinateTIFF(3, 2, sample, { bits, little, compress: little })
      const { ds, engine } = await open([input('shot.tif', file)])
      assert.equal(ds.kind, 'image')
      assert.equal(ds.canMap, true)
      const map = await engine.select({ id: 0, mode: 'map' })
      assert.equal(map.active.coordinates, 'map')
      const settings = { ...map.active.defaults, step: 12, pitch: 8 }
      const cloud = await makeCloud(map, box, settings)
      assert.deepEqual([...cloud.xyz], [...sample.slice(0, 9), ...sample.slice(12)])
      assert.deepEqual([...cloud.origin], [0, 0, 1, 0, 2, 0, 1, 1, 2, 1])
      const zero = await engine.select({ id: 0, mode: 'map0' })
      assert.equal((await makeCloud(zero, box, settings)).sampled, 4)
      assert.throws(() => compatible(layout(zero.active), map.active), /格式/)
      assert.equal((await map.probe({ col: 0, line: 1 }, settings)).valid, false)
      const axis = await map.section(1, 'height', settings)
      assert.deepEqual([...axis.x], [9, 3, 2])
      assert.deepEqual([...axis.y], [NaN, 4, 4])
      assert.deepEqual([...axis.valid], [0, 1, 1])
      assert.deepEqual(spatialAxes(map.active, settings, {}), { x: 1, y: 1, z: 1, unit: '原始单位' })
      assert.deepEqual(cloudAxes(map.active, settings, { x: 0.1, z: 2 }), {
        x: 0.1,
        y: 0.1,
        z: 2,
        unit: 'mm',
      })
      assert.equal((await engine.select({ id: 0 })).active.kind, 'image')
    }
})
test('NPY HWC, Fortran storage and ZIP paths preserve the measured axes', async () => {
  const f = []
  for (let c = 0; c < 3; c++)
    for (let x = 0; x < 3; x++) for (let y = 0; y < 2; y++) f.push(sample[(y * 3 + x) * 3 + c])
  for (const columnMajor of [false, true]) {
    const raw = npy('<f8', [2, 3, 3], new Float64Array(columnMajor ? f : sample), columnMajor)
    const file = input('maps.zip', zipSync({ 'xyz/000.npy': raw }))
    const { ds, engine, settings } = await open([file])
    assert.equal(ds.coordinates, 'map')
    const a = await engine.section(1, 'height', settings)
    assert.deepEqual([...a.values], [6, 8, 0])
    assert.deepEqual([...a.y], [NaN, 4, 4])
    const color = await engine.select({ id: 0, mode: 'matrix' })
    assert.equal(color.active.canMap, true)
    assert.equal(color.active.kind, 'image')
    const { engine: again, settings: s } = await open([input('profile.csv', sectionCSV(a, ds, 0))])
    const b = await again.section(0, 'height', s)
    assert.deepEqual(b.x, a.x)
    assert.deepEqual(b.y, a.y)
    assert.deepEqual(b.valid, a.valid)
    const path = await transect(engine, {
      settings,
      a: { col: 0, line: 0 },
      b: { col: 2, line: 1 },
      channel: 'height',
    })
    const { engine: r, settings: o } = await open([input('line.csv', pathCsv(path, ds, 0, {}))])
    assert.deepEqual((await r.section(0, 'height', o)).y, path.y)
  }
})
test('cropping and recropping preserve each XYZ triple, missingness and layout', async () => {
  const original = await open([input('part_xyz.tiff', coordinateTIFF(3, 2, sample))], 0, 'map0')
  const crop = async (reader, box) =>
    extract(reader.engine, { settings: reader.settings, scale: { x: 0.25, z: 2 }, box })
  const bytes = await crop(original, box)
  const files = unzipSync(new Uint8Array(await bytes.arrayBuffer()))
  assert.ok(files['x.npy'] && files['y.npy'] && !files['x_axis.npy'])
  const round = await open([input('cropped.npz', bytes)])
  assert.equal(round.ds.coordinates, 'map0')
  assert.equal((await makeCloud(round.engine, box, round.settings)).sampled, 4)
  const sub = await crop(round, { ...box, left: 1 })
  const { engine, ds, settings } = await open([input('again.npz', sub)])
  assert.deepEqual(ds.cut.scale, { x: 0.25, z: 2 })
  assert.equal(ds.cut.box.left, 1)
  const { x, y, value } = await engine.probe({ col: 0, line: 1 }, settings)
  assert.deepEqual([x, y, value], [3, 4, 8])
  delete files['y.npy']
  await assert.rejects(open([input('broken.npz', zipSync(files))]))
})
test('flange retains true XY in a fitted plane, cloud and binary PLY, including negative Z', async () => {
  const { ds, engine, settings } = await open([input('flange_xyz.tiff', flange())])
  assert.equal(ds.kind, 'height')
  const axes = spatialAxes(ds, settings, { x: 1, z: 1 })
  const p = await planeInBox(engine, {
    settings,
    axes,
    box: { left: 212, right: 274, top: 55, bottom: 66 },
  })
  assert.equal(p.count, 682)
  assert.ok(Math.abs(p.normal.x / p.normal.z + 0.04) < 1e-6)
  assert.ok(Math.abs(p.normal.y / p.normal.z - 0.05) < 1e-6)
  assert.ok(p.pv < 1e-6)
  assert.ok(p.slab.resolved && p.slab.width <= p.pv + 1e-10)
  for (const q of p.slab.contacts) {
    const probe = await engine.probe(q, settings)
    assert.deepEqual(q.raw, { x: probe.x, y: probe.y, z: probe.value })
  }
  const c = await makeCloud(engine, { left: 0, top: 0, right: 480, bottom: 360 }, settings)
  assert.equal(c.sampled, 95462)
  const restored = ply(await plyBlob(c, undefined, { ds, settings }).arrayBuffer())
  assert.equal(restored.total, c.sampled)
  for (let i = 0; i < c.sampled; i += 13) {
    const expected = flangeAt(c.origin[2 * i], c.origin[2 * i + 1])
    for (let k = 0; k < 3; k++) assert.equal(restored.xyz[3 * i + k], Math.fround(expected[k]))
  }
})
test('rotated meshes never span large jumps in measured Y or a folded cell', async () => {
  const rect = { left: 0, top: 0, right: 6, bottom: 7 }
  for (const fold of [false, true]) {
    const triples = []
    for (let i = 0; i < 7; i++)
      for (let j = 0; j < 6; j++)
        triples.push(
          -i,
          j + (j >= 3 ? (fold ? 0 : 100) : 0) + (fold && i === 4 && j === 4 ? -1.1 : 0),
          1,
        )
    const { engine, settings } = await open([input('rotated_xyz.tiff', coordinateTIFF(6, 7, triples))])
    const { mesh, xyz } = await makeMesh(engine, rect, settings, defaultMesh())
    assert.equal(mesh.faces.length / 3, fold ? 56 : 48)
    for (let i = 0; i < mesh.faces.length; i += 3) {
      const [a, b, c] = mesh.faces.slice(i, i + 3).map(v => v * 3)
      assert.ok(Math.abs(xyz[a + 1] - xyz[c + 1]) < 4)
      assert.ok(
        (xyz[b] - xyz[a]) * (xyz[c + 1] - xyz[a + 1]) - (xyz[b + 1] - xyz[a + 1]) * (xyz[c] - xyz[a]) >
          0,
      )
    }
    await assert.rejects(makeMesh(engine, rect, settings, { ...defaultMesh(), fill: true }), /不插补/)
  }
})

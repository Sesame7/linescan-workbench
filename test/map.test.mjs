import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, zipSync } from 'fflate'
import { input, open, npy } from './helpers.mjs'
import { coordinateTIFF, flange, flangeAt } from '../scripts/map-sample.mjs'
import { flangePCD, pairedMap } from '../scripts/maps.mjs'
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
import { paintCloud } from '../app/camera.ts'
import { readPoint } from '../app/model.ts'
import { projectIdentity } from '../app/evidence.ts'

const sample = [0, 0, 0, 2, 5, -3, -4, 7, 12, 9, NaN, 6, 3, 4, 8, 2, 4, 0]
const box = { left: 0, top: 0, right: 3, bottom: 2 }
test('named intensity, explicit XYZI and PTS RGB preserve signed readings after invalid coordinates', async () => {
  const numbers = [3, -1, 0, 1.25, 7, NaN, 0, 4, 8, -2, 1, -5, 13, 2, -1, NaN]
  const data = '3 -1 0 1.25\n7 NaN 0 4\n8 -2 1 -5\n13 2 -1 NaN'
  for (const [file, mode = 'auto', color = false] of [
    [input('data.xyzi', data)],
    [input('data.pts', '4\n' + data)],
    [input('data.csv', 'I,z,x,y\n1.25,0,3,-1\n4,0,7,NaN\n-5,1,8,-2\n,-1,13,2')],
    [
      input(
        'data.csv',
        'intensity,z,x,y,r,g,b\n1.25,0,3,-1,5,6,7\n4,0,7,NaN,3,2,1\n-5,1,8,-2,11,12,13\n,-1,13,2,30,40,50',
      ),
      'auto',
      true,
    ],
    [
      input(
        'mix.pts',
        '4\n3 -1 0 1.25 5 6 7\n7 NaN 0 4 3 2 1\n8 -2 1 -5 11 12 13\n13 2 -1 NaN 30 40 50',
      ),
      'auto',
      true,
    ],
    [input('data.tsv', data), 'xyzi'],
    [input('array.npy', npy('<f8', [4, 4], Float64Array.from(numbers))), 'xyzi'],
  ]) {
    const { ds, engine, settings } = await open([file], 0, mode)
    assert.equal(ds.totalPoints, 3)
    assert.equal(ds.dropped, 1)
    assert.deepEqual([...engine.points.intensity], [1.25, -5, NaN])
    if (color) assert.deepEqual([...engine.points.rgb], [5, 6, 7, 11, 12, 13, 30, 40, 50])
    const p = readPoint(engine.points, 1)
    assert.deepEqual(p.xyz, [8, -2, 1])
    assert.equal(p.intensity, -5)
    const cloud = await makeCloud(engine, {}, settings)
    const reloaded = ply(await plyBlob(cloud, undefined, { ds, settings }).arrayBuffer())
    assert.deepEqual(reloaded.intensity, engine.points.intensity)
  }
  const ordinary = await open([input('numeric.csv', data)])
  assert.notEqual(ordinary.ds.kind, 'points')
  const xyz = await open([input('positions.xyz', data)])
  assert.equal(xyz.engine.points.intensity, undefined)
  await assert.rejects(open([input('short.xyzi', '1 2 3')]), /四列/)
  await assert.rejects(open([input('bad.xyzi', '0 0 1 1\n0 0 2')]), /列数/)
})
test('PCD intensity stays registered across sparse readings, pseudocolor, direct lookup and image mode', async () => {
  const file = (value = 4095) =>
    input(
      'intensity.pcd',
      [
        'FIELDS intensity x y z',
        'SIZE 4 4 4 4',
        'TYPE F F F F',
        'WIDTH 3',
        'HEIGHT 2',
        'DATA ascii',
        '0 0 0 0',
        '1.25 1 0 0',
        '220 2 0 nan',
        value + ' 0 1 0',
        'NaN 1 1 0',
        '-1.5 2 1 0',
      ].join('\n'),
    )
  const { ds, engine, settings } = await open([file()])
  assert.equal(ds.totalPoints, 5)
  assert.equal(ds.defaults.intensity.max, 4095)
  const points = engine.points
  assert.deepEqual([...points.intensity], [0, 1.25, 4095, NaN, -1.5])
  assert.equal(readPoint(points, 2).intensity, 4095)
  const cloud = await makeCloud(engine, {}, settings)
  const normal = paintCloud(cloud, settings, false)
  const colors = paintCloud(cloud, settings, false, settings.intensity)
  assert.notDeepEqual(normal, colors)
  assert.deepEqual([...colors.slice(9, 12)], [73, 101, 118])
  assert.equal(new Set([0, 6, 9].map(k => String(colors.slice(k, k + 3)))).size, 3)
  const out = ply(await plyBlob(cloud, colors, { ds, settings }).arrayBuffer())
  assert.deepEqual(out.intensity, points.intensity)
  assert.deepEqual(out.rgb, colors)
  const mapped = await engine.select({ id: 0, mode: 'map' })
  assert.equal(mapped.active.defaults.image.type, 'PCD · 32F · I')
  assert.equal(mapped.active.linearGray, false)
  const grey = await mapped.layer(1, 'image')
  assert.deepEqual([...grey.data], [0, 1.25, 220, 4095, NaN, -1.5])
  const texture = await makeCloud(mapped, box, mapped.active.defaults)
  assert.deepEqual([...texture.xyz], [...points.xyz])
  assert.deepEqual([...texture.texture.samples], [...points.intensity])
  assert.equal(texture.texture.unmatched, 1)
  assert.notEqual(
    await projectIdentity(engine),
    await projectIdentity((await open([file(4094)])).engine),
  )
})
test('ASCII organized PCD is opt-in and distinguishes a missing triplet from a real origin', async () => {
  const header =
    'VERSION .7\nFIELDS x y z\nSIZE 4 4 8\nTYPE F F F\nWIDTH 3\nHEIGHT 2\nPOINTS 6\nDATA ascii\n'
  const rows = Array.from({ length: 6 }, (_, i) => sample.slice(3 * i, 3 * i + 3).join(' ')).join('\n')
  const file = input('grid.pcd', header + rows)
  const { ds, engine } = await open([file])
  assert.equal(ds.kind, 'points')
  assert.equal(ds.totalPoints, 5)
  assert.deepEqual(ds.organized, { width: 3, height: 2 })
  const map = await engine.select({ id: 0, mode: 'map' })
  assert.equal(map.active.defaults.image, undefined)
  assert.equal(map.active.defaults.height.type, 'PCD · 32F/32F/64F · XYZ')
  const z = await map.layer(1, 'height')
  assert.deepEqual([...z.mask], [1, 1, 1, 0, 1, 1])
  assert.deepEqual([...z.data], [0, -3, 12, 6, 8, 0])
  assert.equal(z.axis[3], 9)
  assert.ok(Number.isNaN(z.worldY[3]))
  assert.equal((await makeCloud(map, box, map.active.defaults)).sampled, 5)
  const zero = await engine.select({ id: 0, mode: 'map0' })
  assert.equal((await makeCloud(zero, box, zero.active.defaults)).sampled, 4)
  assert.throws(() => compatible(layout(map.active), zero.active), /格式/)
  assert.equal(engine.active.kind, 'points')
  for (const height of [1, 3, 1.5, Infinity]) {
    const other = await open([input('bad.pcd', header.replace('HEIGHT 2', 'HEIGHT ' + height) + rows)])
    assert.ok(!other.ds.canMap)
    await assert.rejects(other.engine.select({ id: 0, mode: 'map' }), /PCD/)
    assert.equal(other.engine.active.totalPoints, 5)
  }
})
test('planar compressed PCD keeps RGB at missing depths and does not shift the next row', async () => {
  const header = Buffer.from(
    'FIELDS x y z rgba\nSIZE 4 4 4 4\nTYPE F F F U\nWIDTH 2\nHEIGHT 2\nDATA binary_compressed\n',
  )
  const values = Buffer.from(Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, NaN, 11, 12).buffer)
  const rgb = Buffer.from(Uint32Array.of(0xff334455, 0xff0000ff, 0xffff0000, 0xff00ff00).buffer)
  // Independently encoded LZF with two 32-byte literal runs.
  const file = Buffer.concat([
    header,
    Buffer.from([66, 0, 0, 0, 64, 0, 0, 0, 31]),
    values.subarray(0, 32),
    Buffer.from([31]),
    values.subarray(32),
    rgb,
  ])
  const { engine, settings, ds } = await open([input('colors.pcd', file)], 0, 'map')
  assert.equal(ds.usedFiles, 1)
  assert.equal(ds.defaults.image.rgb, true)
  assert.equal(ds.linearGray, false)
  assert.deepEqual(
    [...(await engine.layer(1, 'image')).data],
    [51, 68, 85, 0, 0, 255, 255, 0, 0, 0, 255, 0],
  )
  assert.deepEqual([...(await engine.layer(1, 'height')).mask], [1, 0, 1, 1])
  const cloud = await makeCloud(engine, { ...box, right: 2 }, settings)
  assert.deepEqual([...cloud.xyz], [1, 5, 9, 3, 7, 11, 4, 8, 12])
  assert.deepEqual([...cloud.texture.samples], [51, 68, 85, 255, 0, 0, 0, 255, 0])
})
test('the same simulated flange from binary PCD and TIFF plus PNG agrees at all pixels and after cropping', async () => {
  const { files } = pairedMap(2)
  const a = await open(Object.entries(files).map(([path, data]) => input(path, data)))
  const b = await open([input('flange.pcd', flangePCD())], 0, 'map')
  assert.equal(a.ds.coordinates, b.ds.coordinates)
  for (const channel of ['image', 'height']) {
    const r = await a.engine.layer(1, channel),
      s = await b.engine.layer(1, channel)
    for (const name of ['axis', 'worldY', 'mask', 'data']) {
      const x = r[name],
        y = s[name]
      if (!x) {
        assert.equal(y, undefined)
        continue
      }
      assert.equal(x.length, y.length)
      assert.ok(
        x.every((v, i) => Object.is(v, y[i])),
        channel + ' ' + name,
      )
    }
  }
  const crop = { left: 310, top: 161, right: 338, bottom: 196 }
  const blob = await extract(b.engine, { settings: b.settings, scale: { x: 1, z: 1 }, box: crop })
  const c = await open([input('trim.npz', blob)])
  const raw = await makeCloud(b.engine, crop, b.settings)
  const cut = await makeCloud(c.engine, { left: 0, top: 0, right: 28, bottom: 35 }, c.settings)
  assert.deepEqual(cut.xyz, raw.xyz)
  assert.deepEqual(cut.texture.samples, raw.texture.samples)
  assert.equal(cut.texture.samples.length, 28 * 35 * 3)
  assert.deepEqual(c.ds.cut.scale, { x: 1, z: 1 })
})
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

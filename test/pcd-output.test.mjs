import assert from 'node:assert/strict'
import test from 'node:test'
import { flangePCD } from '../scripts/maps.mjs'
import { input, pgm, tiff, open } from './helpers.mjs'
import { asNpy } from '../app/numeric.ts'
import { pcd } from '../app/points.ts'
import { organizedPCD, pcdUnit } from '../app/pcd-output.ts'
import { extract } from '../app/extract.ts'

const output = async ({ engine, settings }, box, scale = {}) =>
  organizedPCD(engine, { settings, box, scale })
async function grid(file) {
  return pcd(await file.arrayBuffer(), 'map')
}

test('a cropped organized PCD retains every finite XYZ, hole and RGB across output chunks', async () => {
  const src = await open([input('flange.pcd', flangePCD())], 0, 'map')
  const { engine, ds } = src
  const height = await engine.layer(ds.first, 'height')
  const image = await engine.layer(ds.first, 'image')
  const box = { left: 11, top: 73, right: 472, bottom: 358 }
  const file = await output(src, box)
  const out = await grid(file)
  assert.deepEqual(out.organized, { width: 461, height: 285 })
  let n = 0
  for (let i = 0; i < out.mask.length; i++) {
    const j = (Math.floor(i / out.width) + box.top) * ds.cols + box.left + (i % out.width)
    assert.equal(out.mask[i], height.mask[j])
    if (out.mask[i]) {
      n++
      assert.equal(out.data[i], height.data[j])
      assert.equal(out.axis[i], height.axis[j])
      assert.equal(out.worldY[i], height.worldY[j])
    } else
      assert.ok(Number.isNaN(out.data[i]) && Number.isNaN(out.axis[i]) && Number.isNaN(out.worldY[i]))
    for (let k = 0; k < 3; k++) assert.equal(out.embeddedImage.data[3 * i + k], image.data[3 * j + k])
  }
  assert.equal(n, 82877)
  const points = pcd(await file.arrayBuffer())
  assert.equal(points.xyz.length, 3 * n)
  assert.equal(points.rejected, 48508)
})
test('calibrated height grids use original sensor indices through repeated crops', async () => {
  const src = await open([
    input(
      'h_R.tiff',
      tiff({ width: 5, height: 5, values: Array.from({ length: 25 }, (_, i) => i - 4) }),
    ),
  ])
  const box = { left: 1, top: 1, right: 5, bottom: 5 }
  assert.equal(pcdUnit(src.ds, src.settings, {}), undefined)
  await assert.rejects(output(src, box, { column: 1, z: 2 }), /三轴标定/)
  const scale = { column: 0.25, pitch: 0.5, z: 0.01 }
  Object.assign(src.settings, { scan: true, reverse: true, step: 6, pitch: 9 })
  const file = await extract(src.engine, { settings: src.settings, box, scale })
  const crop = await open([input('crop.npz', file)])
  const sub = { left: 1, top: 1, right: 4, bottom: 4 }
  const a = await output(crop, sub, scale),
    b = await output(src, { ...box, top: 2, left: 2 }, scale)
  assert.deepEqual(await a.arrayBuffer(), await b.arrayBuffer())
  const g = await grid(a)
  assert.deepEqual([g.axis[0], g.worldY[0], g.data[0]], [0.5, 1, 0.08])
  const head = await a.slice(0, 290).text()
  assert.match(head, /unit mm/)
  assert.match(head, /grid_origin_column_line 2 2/)
  await assert.rejects(output(crop, { ...sub, bottom: 2 }, scale), /至少需要两行/)
  crop.settings.floor = 1000
  await assert.rejects(output(crop, sub, scale), /没有有效三维点/)
})
test('line lag, independent intensity, X coverage, filtering and unfilled holes survive a round trip', async () => {
  const src = await open(
    [7, 8, 9].flatMap(n => [
      input(
        `scan_${n}.pgm`,
        pgm(3, 2, (_, y) => n + y),
      ),
      input(`scan_${n}_R.tif`, tiff({ width: 3, values: [n, n, n, n, n + 2, n] })),
      ...(n === 8 ? [] : [input(`scan_${n}_X.tif`, tiff({ width: 3, values: [-2, -1, 0, -2, -1, 0] }))]),
    ]),
  )
  Object.assign(src.settings, { offset: 1, reverse: true, floor: 8 })
  const file = await output(
    src,
    { left: 0, top: 0, right: 3, bottom: 6 },
    { x: 2, pitch: 0.125, z: 0.5 },
  )
  const g = await grid(file)
  assert.equal(
    g.mask.reduce((a, b) => a + b),
    7,
  )
  assert.deepEqual([g.axis[1], g.worldY[1], g.data[1]], [-2, 0, 4.5])
  assert.deepEqual([g.axis[9], g.worldY[9], g.data[9]], [-4, 0.375, 4.5])
  assert.ok(Number.isNaN(g.data[4]) && Number.isNaN(g.data[17]))
  assert.deepEqual([...g.embeddedImage.data.filter((_, i) => i % 3 === 0)], [7, 8, 8, 9, 9, 10])
  assert.deepEqual([...pcd(await file.arrayBuffer()).intensity], [7, 9, 9, 9, 9, 9, 9])
})
test('large original positions retain sub-micron differences and measured Y is not inferred from rows', async () => {
  const v = 1e8 + 0.0000002
  const samples = asNpy(new Float64Array([v, -2, 3, 0, 0, 0, -4, v, 5, 1, 2, 3]), [2, 2, 3])
  const src = await open([input('part_xyz.npy', samples)])
  const box = { left: 0, top: 0, right: 2, bottom: 2 }
  const g = await grid(await output(src, box))
  assert.equal(g.axis[0], v)
  assert.equal(g.worldY[2], v)
  assert.equal(g.mask[1], 1)
  const m = await grid(await output(src, box, { x: 2, z: 5 }))
  assert.deepEqual([m.axis[0], m.worldY[0], m.data[0]], [2 * v, -4, 15])
})

test('a dark color crop retains 8-bit RGB and independent alpha holes through NPZ and PCD', async () => {
  const { encode } = await import('fast-png')
  const xyz = asNpy(new Float64Array([0, 0, 0, -1, 1, 1, 4, 5, 6, 7, 8, 9]), [2, 2, 3])
  const rgb = encode({
    width: 2,
    height: 2,
    data: new Uint8Array([2, 15, 3, 255, 5, 6, 7, 255, 8, 9, 10, 0, 11, 12, 13, 255]),
    channels: 4,
    depth: 8,
  })
  const src = await open([input('part_xyz.npy', xyz), input('part_rgb.png', rgb)])
  const box = { left: 0, top: 0, right: 2, bottom: 2 }
  const cut = await extract(src.engine, { box, settings: src.settings, scale: {} })
  for (const source of [src, await open([input('dark.npz', cut)])]) {
    const g = await grid(await output(source, box))
    assert.deepEqual([...g.mask], [1, 1, 1, 1])
    assert.deepEqual([...g.embeddedImage.mask], [1, 1, 0, 1])
    assert.deepEqual([...g.embeddedImage.data], [2, 15, 3, 5, 6, 7, 0, 0, 0, 11, 12, 13])
  }
})

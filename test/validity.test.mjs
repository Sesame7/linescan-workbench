import assert from 'node:assert/strict'
import test from 'node:test'
import { getRegion } from '../app/analysis.ts'
import { bandMap } from '../app/signals.ts'
import { makeCloud } from '../app/cloud.ts'
import { extract } from '../app/extract.ts'
import { rejection } from '../app/model.ts'
import { open, input } from './helpers.mjs'
import { asNpy } from '../app/numeric.ts'
import { inspectScan } from '../app/inspection.ts'
import { pixels } from '../app/pixels.ts'

test('invalid green, blue and alpha keep raw readings, never enter image statistics or 3D textures', async () => {
  const xyz = asNpy(new Float64Array([0, 0, 1, 1, 0, 1, 2, 0, 1, 0, 1, 2, 1, 1, 2, 2, 1, 2]), [2, 3, 3])
  const rgba = asNpy(
    new Float64Array([
      1,
      400,
      0,
      255,
      1,
      NaN,
      32,
      255,
      1,
      30,
      NaN,
      255,
      1,
      3,
      4,
      0,
      1,
      2,
      3,
      255,
      1,
      5,
      3,
      -5,
    ]),
    [2, 3, 4],
  )
  const files = [input('part_xyz.npy', xyz), input('part_rgb.npy', rgba)]
  const { engine: e, settings: s, ds: d } = await open(files)

  const box = { top: 0, left: 0, right: 3, bottom: 2 }
  assert.equal(d.defaults.image.high, 400)
  const m = [1, 0, 0, 0, 1, 0]
  const frame = await e.layer(1, 'image')
  const tile = pixels(frame, { frame: 1, channel: 'image', bin: 1 }, s)
  assert.deepEqual(
    [...tile.data.filter((_, i) => i % 4 === 3)],
    m.map(x => 255 * x),
  )
  const section = await e.section(0, 'image', s)
  assert.deepEqual([...section.valid], [1, 0, 0])
  const region = await getRegion(e, { box, settings: s, channel: 'image', along: true })
  assert.equal(region.valid, 2)
  const stats = (await inspectScan(e, s)).frames
  assert.deepEqual(
    stats.map(a => a.valid),
    [2, 6],
  )
  assert.equal(stats[0].mean, region.mean)
  const bands = await bandMap(e, s, 'image', 0, 2, 0, 3, 1, async () => {}, 0, 1)
  assert.deepEqual(bands.means, region.data)
  const p = await e.probe({ line: 0, col: 1 }, s)
  assert.deepEqual(p.image, [1, NaN, 32, 255])
  assert.equal(p.imageFlags, rejection.invalid)
  assert.equal(p.heightFlags, 0)
  const cloud = await makeCloud(e, box, s)
  assert.equal(cloud.texture.unmatched, 4)
  assert.deepEqual(
    [...cloud.texture.samples.filter((_, i) => i % 3 === 0)].map(v => Number(Number.isFinite(v))),
    m,
  )
  const cut = await extract(e, { box, settings: s, scale: {} })
  const again = await open([input('cut.npz', cut)])
  assert.deepEqual([...(await again.engine.layer(1, 'image')).mask], m)
})
test('probe distinguishes no return, a missing coordinate, range filtering and a device mask', async () => {
  const data = 'line,col,x,z,valid\n0,0,1,-22,1\n0,1,,90,1\n0,2,3,234,0\n0,4,4,305,1\n1,1,1,5,1'
  const { engine, settings } = await open([input('test.csv', data)])
  Object.assign(settings, { missing: -22, ceiling: 300 })
  for (const [col, flags] of [
    rejection.missing,
    rejection.x,
    rejection.invalid,
    rejection.absent,
    rejection.range,
  ].entries()) {
    const p = await engine.probe({ line: 0, col }, settings)
    assert.equal(p.heightFlags, flags)
    assert.equal(p.imageFlags, undefined)
    assert.equal(p.valid, false)
  }
})

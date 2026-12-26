import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encode } from 'fast-png'
import { unzipSync, zipSync } from 'fflate'
import { extract } from '../app/extract.ts'
import { original, cutName } from '../app/cut.ts'
import { rejection } from '../app/model.ts'
import { npy, asNpy } from '../app/numeric.ts'
import { open, input, pgm, tiff } from './helpers.mjs'

const whole = { top: 0, left: 0, right: 2, bottom: 2 }
async function roundtrip(src, box = whole, options = {}, scale = {}) {
  const data = await extract(src.engine, { settings: { ...src.settings, ...options }, scale, box })
  const out = await open([input('result.npz', data)])
  assert.equal(out.index.groups.length, 1)
  assert.equal(out.index.skipped, 0)
  const files = unzipSync(new Uint8Array(await data.arrayBuffer()))
  return {
    ...out,
    files,
    values(name) {
      return Array.from(npy(files[name + '.npy'].slice().buffer).data)
    },
  }
}
test('native cut keeps unfiltered Z, mask reasons and calibration when settings change', async () => {
  const a = await open([input('a_R.tiff', tiff()), input('a_X.tiff', tiff({ values: [-1, 1.2, 2, 3] }))])
  const b = await roundtrip(a, whole, { missing: -8, ceiling: 1.1 }, { x: 0.5, z: 0.2, pitch: 0.1 })
  assert.deepEqual(b.values('height'), [1, -8, 1.25, NaN])
  assert.deepEqual(b.values('height_flags'), [0, rejection.missing, rejection.range, rejection.invalid])
  assert.equal(b.ds.cut.scale.z, 0.2)
  assert.equal(b.settings.missing, -8)
  assert.notEqual(b.settings.height.low, -8)
  const s = await b.engine.section(1, 'height', b.settings)
  assert.deepEqual([...s.valid], [0, 0])
  assert.deepEqual([...(await b.engine.section(1, 'height', a.settings)).valid], [1, 0])
  assert.equal((await b.engine.probe({ line: 0, col: 1 }, a.settings)).valid, true)
  assert.equal((await b.engine.probe({ line: 0, col: 0 }, b.settings)).x, -1)
})
test('overlapping channels keep distinct absolute identifiers through empty rows and a second crop', async () => {
  const layers = []
  for (const k of [17, 18, 20])
    for (const suffix of ['gray', 'height', 'x']) {
      if (k === 18 && suffix === 'x') continue
      layers.push(
        input(
          'private/name/' + k + '_' + suffix + '.pgm',
          pgm(7, 5, (x, y) => x + 7 * y + k),
        ),
      )
    }
  const a = await open(layers)
  const box = { top: 2, bottom: 18, left: 1, right: 6 }
  const b = await roundtrip(a, box, { scan: true, reverse: true, offset: 2 })
  assert.equal(b.settings.offset, 0)
  assert.equal(b.settings.reverse, true)
  assert.deepEqual(original(b.ds.cut, 2, true), { frame: 18, row: 1 })
  assert.deepEqual(original(b.ds.cut, 2), { frame: 17, row: 4 })
  assert.equal(b.values('height_flags')[5], rejection.x)
  assert.equal(b.values('height_flags')[30], rejection.absent)
  assert.equal(b.values('image_flags')[40], rejection.absent)
  assert.equal(b.values('height')[5], 19)
  assert.ok(Number.isNaN(b.values('height')[30]))
  assert.ok(!new TextDecoder().decode(b.files[cutName]).includes('private/'))
  const c = await roundtrip(b, { top: 1, bottom: 15, left: 2, right: 4 })
  assert.deepEqual(c.values('column'), [3, 4])
  assert.deepEqual(c.values('line'), b.values('line').slice(1, -1))
  assert.deepEqual(c.values('height_row'), b.values('height_row').slice(1, -1))
  assert.deepEqual(c.values('height_frame'), b.values('height_frame').slice(1, -1))
  assert.equal(c.values('height_flags')[0], rejection.x)
  assert.equal(c.values('height_flags')[10], rejection.absent)
  assert.equal((await c.engine.probe({ line: 0, col: 0 }, c.settings)).valid, false)
  for (let i = 0; i < 14; i++) {
    const one = await a.engine.probe({ line: 3 + i, col: 3 }, { ...a.settings, offset: 2 })
    const two = await c.engine.probe({ line: i, col: 0 }, c.settings)
    assert.equal(two.valid, one.valid)
    if (one.image) assert.deepEqual(two.image, one.image)
    if (one.valid) assert.equal(two.value, one.value)
  }
})
test('native cut preserves camera clock, zero encoder and negative X in Profile CSV', async () => {
  const a = await open([
    input(
      'capture.csv',
      'Profile\nFrame Count,Column Count\n3,3\nFrame,Time,Encoder,Axis,-2,-1,4\n10,200,0,Z,5,6,7\n11,222,0,Z,9,,33\n12,244,0,Z,0,-1,2',
    ),
  ])
  const b = await roundtrip(a, { top: 1, left: 1, right: 3, bottom: 3 })
  assert.ok(b.ds.embedded.clock)
  assert.ok(b.ds.axis && !b.ds.paired)
  const p = await b.engine.probe({ line: 1, col: 0 }, b.settings)
  assert.deepEqual(p.sensor, { clock: 244, counter: 12, encoder: 0 })
  assert.ok(p.valid)
  assert.equal(p.x, -1)
  assert.equal(p.value, -1)
})
test('native image cut keeps untouched color values and transparency', async () => {
  const data = Uint16Array.from([1000, 2000, 3000, 0, 1, 2, 3, 65535, 33000, 55, 1, 31456, 8, 9, 10, 0])
  const a = await open([
    input('untouched.png', encode({ width: 2, height: 2, depth: 16, channels: 4, data })),
  ])
  const b = await roundtrip(a)
  const full = npy(b.files['image.npy'].slice().buffer, true)
  assert.deepEqual([...full.data], [...data])
  assert.deepEqual(b.values('image_flags'), [2, 0, 0, 2])
  assert.deepEqual([...(await b.engine.section(1, 'image', b.settings)).valid], [1, 0])
  assert.equal((await b.engine.layer(1, 'image')).alphaMax, 65535)
})
test('interrupted and malformed cuts cannot silently fall back to independent channel files', async () => {
  const a = await open([input('iris.pgm', pgm(4, 4))])
  await assert.rejects(
    extract(a.engine, { box: whole, scale: {}, settings: a.settings }, () => {
      throw new Error('stop')
    }),
    /stop/,
  )
  await assert.rejects(
    extract(a.engine, { box: { ...whole, left: -1 }, scale: {}, settings: a.settings }),
    /超出/,
  )
  const b = await roundtrip(a)
  const bad = async files => open([input('bad.npz', zipSync(files))])
  await assert.rejects(bad({ ...b.files, [cutName]: new Uint8Array([1, 2, 3]) }), /NPY/)
  const wrong = await asNpy(new Uint8Array(3)).arrayBuffer()
  await assert.rejects(bad({ ...b.files, 'image_flags.npy': new Uint8Array(wrong) }), /尺寸/)
})

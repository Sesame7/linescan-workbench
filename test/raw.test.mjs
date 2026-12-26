import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { getRegion } from '../app/analysis.ts'
import { makeCloud } from '../app/cloud.ts'
import { sectionCSV, regionCSV } from '../app/measure.ts'
import { lineCount, mono, recordAt } from '../app/model.ts'
import { pixels } from '../app/pixels.ts'
import { scaleFor } from '../app/palette.ts'
import { rawRaster, dimensions } from '../app/raw.ts'
import { blocks } from '../app/tiles.ts'
import { input, open, pgm } from './helpers.mjs'

const layout = { cols: 2, format: 'u2', little: false, skip: 3, stride: 6, mode: 'height' }
const padded = Uint8Array.of(9, 8, 7, 0, 1, 0x40, 2, 3, 4, 0, 0, 255, 255, 3, 4)
test('raw layout validates row length, header, padding and byte order', () => {
  assert.deepEqual(dimensions(padded.length, layout), { cols: 2, rows: 2, lineBytes: 4, step: 6 })
  assert.deepEqual([...rawRaster(padded.buffer, layout).data], [1, 16386, 0, 65535])
  assert.deepEqual(
    [...rawRaster(padded.buffer, { ...layout, format: 'i2', little: true }).data],
    [256, 576, 0, -1],
  )
  assert.throws(() => dimensions(16, layout), /余 1/)
  assert.throws(() => dimensions(15, { ...layout, cols: 0 }), /列数/)
  assert.throws(() => dimensions(15, { ...layout, stride: 3 }), /行字节数/)
  assert.throws(() => dimensions(15, { ...layout, skip: 15 }), /文件头/)
  assert.throws(() => dimensions(15, { ...layout, format: 'f2' }), /类型/)
})
test('RAW in a ZIP is decoded only after an explicit choice and can be reinterpreted', async () => {
  const e = new Engine()
  const { groups } = await e.index([input('a.zip', zipSync({ 'scan.r16': padded }))])
  assert.equal(groups[0].rawBytes, padded.length)
  await assert.rejects(e.open({ id: 0 }), /行宽/)
  const ds = await e.open({ id: 0, raw: layout })
  assert.equal(ds.kind, 'height')
  assert.equal((await e.probe({ line: 1, col: 1 }, ds.defaults)).value, 65535)
  const gray = await e.select({ id: 0, raw: { ...layout, mode: 'image' } })
  assert.equal(gray.active.kind, 'image')
  assert.equal((await gray.probe({ line: 1, col: 1 }, gray.active.defaults)).image[0], 65535)
})
test('streamed raw has a short final tile but one continuous row coordinate', async () => {
  const cols = 4096,
    rows = 1025
  const data = new Uint8Array(3 + cols * rows)
  data[data.length - cols - 1] = 21
  data[data.length - 1] = 43
  const engine = new Engine()
  await engine.index([input('scan.raw', data)])
  const ds = await engine.open({ id: 0, raw: { ...layout, cols, format: 'u1', stride: 0 } })
  assert.equal(ds.streamLines, rows)
  assert.equal(ds.frames, 1)
  assert.equal(lineCount(ds), rows)
  assert.equal((await engine.layer(2, 'height')).height, 1)
  assert.deepEqual(recordAt(ds, 1024), { frame: 1, row: 1024 })
  const p = await engine.probe({ line: 1024, col: 4095 }, ds.defaults)
  assert.deepEqual([p.value, p.frame, p.row, p.depthFrame, p.depthRow], [43, 1, 1024, 1, 1024])
  const curve = await engine.section(1024, 'height', ds.defaults)
  assert.ok(sectionCSV(curve, ds, 0).endsWith('1,1024,4095,43,1,1024\r\n'))
  const box = { top: 1023, bottom: 1025, left: 4095, right: 4096 }
  const settings = { ...ds.defaults, scan: true, reverse: true }
  const roi = await getRegion(engine, { box, channel: 'height', settings, sampleBand: false })
  assert.equal(roi.mean, 32)
  assert.ok(regionCSV(roi, undefined, ds, 0).includes('0,1,1024,,43,1'))
  const point = await makeCloud(engine, box, settings)
  assert.deepEqual([...point.xyz], [4095, 1023, 21, 4095, 1024, 43])
})
test('large RAW recording is read from file slices, even at offsets greater than 4 GiB', async () => {
  const spans = []
  const file = {
    size: 2 ** 32 + 4096,
    arrayBuffer() {
      throw Error('unsafe whole-file read')
    },
    slice(a, b) {
      spans.push([a, b])
      assert.ok(b > a && b - a <= 16 * 1024 * 1024)
      return {
        async arrayBuffer() {
          return new Uint8Array(b - a).fill(a >= 2 ** 32 ? 78 : 12).buffer
        },
      }
    },
  }
  const e = new Engine()
  await e.index([{ path: 'large.bin', file }])
  const ds = await e.open({
    id: 0,
    raw: { cols: 4096, format: 'u1', little: true, stride: 0, skip: 0, mode: 'image' },
  })
  assert.equal(ds.streamLines, 2 ** 20 + 1)
  assert.equal((await e.probe({ line: 2 ** 20, col: 4095 }, ds.defaults)).image[0], 78)
  assert.deepEqual(spans, [
    [0, 4194304],
    [2 ** 32, 2 ** 32 + 4096],
  ])
})
test('16K native zoom clips to 1024 pixel blocks without global reduction', () => {
  const width = 16384,
    height = 32
  const values = new Uint8Array(width * height)
  values[width - 4] = 209
  const r = mono(values, width, height, 'RAW', 'image')
  const clips = blocks({ left: 15359, right: 16384, top: 0, bottom: 12 }, width, height, 1)
  assert.deepEqual(
    clips.map(c => [c.left, c.right]),
    [
      [14336, 15360],
      [15360, 16384],
    ],
  )
  const p = pixels(
    r,
    { channel: 'image', frame: 1, bin: 1, clip: clips[1] },
    { image: scaleFor(r, 'image', false, null), palette: 'mono' },
  )
  assert.equal(p.width, 1024)
  assert.equal(p.height, 32)
  assert.deepEqual([...p.data.slice(4080, 4088)], [209, 209, 209, 255, 0, 0, 0, 255])
})
test('user can reinterpret an unsigned gray raster as height without changing the source', async () => {
  const { engine, ds } = await open([input('image.pgm', pgm(4, 3))])
  const depth = await engine.select({ id: 0, interpret: 'height' })
  assert.equal(ds.kind, 'image')
  assert.equal(depth.active.kind, 'height')
  assert.equal((await depth.probe({ line: 2, col: 3 }, depth.active.defaults)).value, 11)
  assert.equal((await engine.probe({ line: 2, col: 3 }, ds.defaults)).image[0], 11)
})

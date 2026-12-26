import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { encode as png } from 'fast-png'
import { npy as readNpy, portable } from '../app/numeric.ts'
import { textData } from '../app/tables.ts'
import { decodeImage } from '../app/images.ts'
import { pcd, ply } from '../app/points.ts'
import { las } from '../app/las.ts'
import { zipIndex } from '../app/zip.ts'
import { plyBlob } from '../app/scene.ts'
import { input, asText, npy, tiff, pgm, open } from './helpers.mjs'

test('LAS version 1.4 uses extended counts, scaled integer coordinates, RGB and record stride', async () => {
  const data = new ArrayBuffer(400 + 2 * 42),
    v = new DataView(data)
  v.setUint32(0, 0x4c415346)
  v.setUint8(24, 1)
  v.setUint8(25, 4)
  v.setUint16(94, 375, true)
  v.setUint32(96, 400, true)
  v.setUint8(104, 7)
  v.setUint16(105, 42, true)
  v.setBigUint64(247, 2n, true)
  for (const [i, n] of [0.25, 0.5, 0.125, 1e7, -100, 3.5].entries()) v.setFloat64(131 + 8 * i, n, true)
  v.setInt32(400, -3, true)
  v.setInt32(404, 7, true)
  v.setInt32(408, 4, true)
  v.setInt32(442, 1, true)
  v.setUint16(430, 65535, true)
  v.setUint16(432, 257, true)
  v.setUint16(434, 32768, true)
  const { engine, ds } = await open([input('test.las', data)])
  assert.equal(ds.totalPoints, 2)
  assert.deepEqual([...engine.points.xyz], [9999999.25, -96.5, 4, 10000000.25, -100, 3.5])
  assert.deepEqual([...engine.points.rgb], [255, 1, 128, 0, 0, 0])
  assert.throws(() => las(data.slice(0, 470)), /截断/)
  v.setUint8(104, 135)
  assert.throws(() => las(data), /压缩/)
  v.setUint8(104, 0)
  v.setUint8(25, 2)
  v.setUint32(107, 2, true)
  assert.equal(las(data).rgb, undefined)
  v.setFloat64(131, NaN, true)
  assert.throws(() => las(data), /比例/)
})
test('both TIFF byte orders retain float NaN, negative values and precision', async () => {
  for (const little of [true, false]) {
    const raster = await decodeImage(tiff({ little }), 'tif')
    assert.equal(raster.mode, 'height')
    assert.deepEqual([...raster.data], [1, -8, 1.25, NaN])
  }
})
test('integer TIFF signedness and compressed strips', async () => {
  for (const compress of [true, false]) {
    for (const [kind, values] of [
      [1, [0, 4, 65535, 1650]],
      [2, [-32768, 32000, -1, 0]],
    ]) {
      const raster = await decodeImage(tiff({ bits: 16, values, kind, compress }), 'tiff')
      assert.deepEqual([...raster.data], values)
    }
  }
})
test('broken TIFF tags and incomplete pixel blocks are refused', async () => {
  const tiny = tiff().slice(0, 15)
  await assert.rejects(decodeImage(tiny, 'tiff'))
  const corrupt = tiff()
  new DataView(corrupt).setUint32(10 + 4, 0xffffffff, true)
  await assert.rejects(decodeImage(corrupt, 'tiff'), /标签/)
  await assert.rejects(decodeImage(tiff().slice(0, -1), 'tiff'), /不完整/)
})
test('16-bit PNG is read numerically without browser downconversion', async () => {
  const spec = {
    width: 3,
    height: 2,
    data: Uint16Array.of(0, 1, 257, 1650, 65001, 65535),
    channels: 1,
    depth: 16,
  }
  const data = png(spec).slice().buffer
  const raster = await decodeImage(data, 'png')
  assert.equal(raster.mode, 'height')
  assert.deepEqual([...raster.data], [0, 1, 257, 1650, 65001, 65535])
})
test('Netpbm and bottom-up PFM data', () => {
  assert.deepEqual([...portable(asText('P2\n3 1\n10\n1 2 3\n')).data], [1, 2, 3])
  const header = new TextEncoder().encode('Pf\n2 2\n-1.0\n')
  const raw = new Uint8Array([...header, ...new Uint8Array(Float32Array.of(7.5, 5, 6, -2).buffer)])
  assert.deepEqual([...portable(raw.buffer).data], [6, -2, 7.5, 5])
  assert.deepEqual([...portable(pgm(3, 2).buffer).data], [0, 1, 2, 3, 4, 5])
})
test('NumPy half floats and 64-bit integers preserve values or fail explicitly', () => {
  const half = readNpy(npy('<f2', [5], Uint16Array.of(0xbc00, 0x3e00, 0x7e00, 0x0001, 0x7c00)).buffer)
  assert.deepEqual([...half.data], [-1, 1.5, NaN, 2 ** -24, Infinity])
  assert.deepEqual(
    [...readNpy(npy('<i8', [2], BigInt64Array.of(-10000000000n, 300n)).buffer).data],
    [-1e10, 300],
  )
  assert.throws(() => readNpy(npy('<u8', [1], BigUint64Array.of(2n ** 58n)).buffer), /安全范围/)
})
test('a NumPy matrix can explicitly become XYZ or an XZ profile', async () => {
  const inputFile = input('cloud.npy', npy('<f8', [2, 3], Float64Array.of(1, 2, 3, 4, 5, 6)))
  const { engine, ds } = await open([inputFile])
  assert.equal(ds.kind, 'height')
  assert.equal(ds.array, true)
  const xyz = await engine.select({ id: 0, mode: 'xyz' })
  assert.deepEqual([...xyz.points.xyz], [1, 2, 3, 4, 5, 6])
  await assert.rejects(engine.select({ id: 0, mode: 'xz' }))
  const curve = await open([input('a.npy', npy('<f4', [2, 2], Float32Array.of(-1, 2, 4, -5)))], 0, 'xz')
  const v = await curve.engine.section(0, 'height', curve.settings)
  assert.deepEqual([...v.x], [-1, 4])
  assert.deepEqual([...v.values], [2, -5])
})
test('numeric NPY supports Fortran order and big-endian data and rejects object arrays', () => {
  const m = readNpy(npy('<i2', [2, 3], Int16Array.of(1, 2, 3, 4, 5, 6), true).buffer)
  assert.deepEqual([...m.data], [1, 3, 5, 2, 4, 6])
  const row = readNpy(npy('>u2', [2], Uint8Array.of(0, 3, 255, 255)).buffer)
  assert.deepEqual([...row.data], [3, 65535])
  assert.throws(() => readNpy(npy('|O', [1], Uint8Array.of(12)).buffer))
})
test('NPZ accepts numeric members and ignores hidden files', async () => {
  const data = zipSync({
    'height.npy': npy('<f4', [2, 2], Float32Array.of(1, 2, 3, 4)),
    '.hidden.npy': new Uint8Array(3),
  })
  const { ds, index } = await open([input('raster.npz', data)])
  assert.equal(index.skipped, 1)
  assert.equal(ds.kind, 'height')
  assert.equal(ds.cols, 2)
})
test('archive data is checked against the CRC on first read', async () => {
  const data = zipSync({ 'sample.pgm': pgm(3, 2) }, { level: 0 })
  data[30 + 'sample.pgm'.length + 2] ^= 1
  const members = await zipIndex(new Blob([data]))
  await assert.rejects(members[0].read(), /校验/)
  await assert.rejects(zipIndex(new Blob([new Uint8Array(4)])))
})
test('sensor CSV keeps the X axis, blank Z cells, zeroes, and negative Z', () => {
  const data =
    'Info\r\nany\r\nProfile\r\nCount,Width\r\n2,3,0\r\nFrame,Axis,-1,0,1\r\n1,Z,-12,,0\r\n2,Z,1,3,4'
  const r = textData(data, 'csv')
  assert.deepEqual([...r.axis], [-1, 0, 1])
  assert.deepEqual([...r.data], [-12, NaN, 0, 1, 3, 4])
  assert.throws(() => textData(data.replace('2,Z', '2,Y'), 'csv'), /列数/)
})
test('ambiguous tables can be switched explicitly', () => {
  const text = '1,2,3\n4,5,6\n7,8,9\n10,11,12'
  assert.equal(textData(text, 'csv').kind, 'points')
  assert.equal(textData(text, 'csv', 'matrix').width, 3)
  assert.deepEqual([...textData('X;Z\n-3.5;-9\n0;2.5', 'csv').data], [-9, 2.5])
  assert.equal(textData('1\t2\n3\t4', 'tsv', 'matrix').height, 2)
  assert.throws(() => textData('X,Z\n1,2\n1,2,3', 'csv'), /列数/)
  assert.throws(() => textData('bad input', 'txt'))
})
test('XYZ header may reorder fields, invalid coordinates do not become zero', () => {
  const result = textData('Z,Y,X,red,green,blue\n1,2,3,59,89,90\n5,,6,7,8,9', 'csv')
  assert.deepEqual([...result.xyz], [3, 2, 1])
  assert.deepEqual([...result.rgb], [59, 89, 90])
  assert.equal(result.rejected, 1)
  const pts = textData('2\n0 1 2 400 4 5 6\n7 8 9 50 1 2 3', 'pts')
  assert.deepEqual([...pts.rgb], [4, 5, 6, 1, 2, 3])
})
test('ASCII PLY handles custom scalars and skips degenerate faces', () => {
  const points = ply(
    asText(
      'ply\nformat ascii 1.0\nelement vertex 2\nproperty float z\nproperty uchar v\nproperty float y\nproperty float x\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n30 0 20 10\n60 0 50 40\n3 0 1 0\n',
    ),
  )
  assert.deepEqual([...points.xyz], [10, 20, 30, 40, 50, 60])
  assert.ok(points.note)
})
test('binary PLY export round trips original doubles and colors', async () => {
  const xyz = Float64Array.of(1.012345678, -400000.112, 1, -3, 8, -6)
  const c = Uint8Array.of(0, 10, 222, 255, 128, 60)
  const points = ply(await plyBlob({ xyz, origin: Uint32Array.of(3, 2, 9, 8) }, c).arrayBuffer())
  assert.deepEqual(points.xyz, xyz)
  assert.deepEqual(points.rgb, c)
})
test('PCD reads packed RGB and multi-count fields in ASCII and binary', () => {
  const head =
    'VERSION .7\nFIELDS x y normal z rgb\nSIZE 4 4 4 4 4\nTYPE F F F F U\nCOUNT 1 1 3 1 1\nPOINTS 1\nDATA '
  const a = pcd(asText(head + 'ascii\n1.5 2 0 0 1 -5 16711808\n'))
  assert.deepEqual([...a.xyz], [1.5, 2, -5])
  assert.deepEqual([...a.rgb], [255, 0, 128])
  const vals = Float32Array.of(1.5, 2, 0, 0, 1, -5, 0)
  new Uint32Array(vals.buffer)[6] = 16711808
  const b = pcd(
    new Uint8Array([...new TextEncoder().encode(head + 'binary\n'), ...new Uint8Array(vals.buffer)])
      .buffer,
  )
  assert.deepEqual(b.xyz, a.xyz)
  assert.deepEqual(b.rgb, a.rgb)
})
test('PCD LZF planar fields are re-interleaved', () => {
  const head = 'VERSION .7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nPOINTS 2\nDATA binary_compressed\n'
  const data = new Uint8Array([
    ...new TextEncoder().encode(head),
    25,
    0,
    0,
    0,
    24,
    0,
    0,
    0,
    23,
    ...new Uint8Array(Float32Array.of(1, 4, 2, 5, 3, 6).buffer),
  ])
  assert.deepEqual([...pcd(data.buffer).xyz], [1, 2, 3, 4, 5, 6])
  assert.throws(() => pcd(data.buffer.slice(0, -2)))
})
test('OBJ retains vertices when the face is degenerate', () => {
  const model = textData('v 0 0 0\nv 1 5 2\nvt 0 0\nf 1 2 1\n', 'obj')
  assert.deepEqual([...model.xyz], [0, 0, 0, 1, 5, 2])
})

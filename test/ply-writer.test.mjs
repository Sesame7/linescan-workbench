import assert from 'node:assert/strict'
import test from 'node:test'
import { PlyWriter } from '../app/ply-writer.ts'
import { plyBlob, originals } from '../app/ply-output.ts'
import { ply } from '../app/points.ts'

test('shared PLY blocks keep face order, double precision, colours and large indices across flushes', async () => {
  const n = 32771
  const xyz = Float64Array.from({ length: 3 * n }, (_, i) => 1e8 + 0.000125 * i)
  for (let i = 0; i < n; i++) xyz[3 * i + 1] = i % 5
  const rgb = Uint8Array.from({ length: 3 * n }, (_, k) => k % 251)
  const faces = Uint32Array.from({ length: 3 * (n - 2) }, (_, i) => Math.floor(i / 3) + (i % 3))
  const file = plyBlob({ xyz, mesh: { faces }, pointOffset: 8e9, step: 1 }, rgb)
  const data = await file.arrayBuffer()
  const header = Buffer.from(data).indexOf('end_header\n') + 11
  assert.equal(data.byteLength - header, 35 * n + 13 * (n - 2))
  const view = new DataView(data, header)
  for (const i of [0, 16383, 16384, 32767, 32768, n - 1]) {
    assert.equal(view.getFloat64(i * 35 + 24, true), 8e9 + i)
    assert.equal(view.getUint8(i * 35 + 32), rgb[3 * i])
  }
  const out = ply(data)
  assert.deepEqual(out.xyz, xyz)
  assert.deepEqual(out.rgb, rgb)
  assert.deepEqual(out.mesh.faces, faces)
})
test('real readings can be streamed from edited meshes without sharing output colour indices', async () => {
  const xyz = Float64Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9)
  const rgb = Uint8Array.of(20, 24, 28, 10, 20, 30, 40, 50, 60)
  const edits = {
    codes: Uint8Array.of(1, 2, 0),
    raw: Float64Array.of(-80, NaN, 9),
    filled: 1,
    smoothed: 1,
  }
  const file = originals({ xyz, rgb, mesh: { faces: Uint32Array.of(0, 1, 2), edits } })
  const out = ply(await file.arrayBuffer())
  assert.deepEqual(out.xyz, Float64Array.of(1, 2, -80, 7, 8, 9))
  assert.deepEqual(out.rgb, Uint8Array.of(20, 24, 28, 40, 50, 60))
  assert.equal(out.mesh, undefined)
})
test('partial records and invalid face references never become downloads', () => {
  const missing = new PlyWriter(['uint column'])
  missing.vertex(1, 2, 3)
  assert.throws(() => missing.finish([]), /顶点字段/)
  assert.throws(() => missing.vertex(4, 5, 6), /顶点字段/)
  const invalid = new PlyWriter()
  invalid.vertex(0, 0, 0)
  assert.throws(() => invalid.finish([], Uint32Array.of(0, 1, 2)), /三角面/)
})

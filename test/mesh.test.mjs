import { test } from 'node:test'
import assert from 'node:assert/strict'
import { input, open, pgm, tiff, asText } from './helpers.mjs'
import { makeMesh, defaultMesh } from '../app/mesh.ts'
import { makeCloud } from '../app/cloud.ts'
import { ply } from '../app/points.ts'
import { stl } from '../app/stl.ts'
import { plyBlob, originals } from '../app/ply-output.ts'
import { drawTriangles } from '../app/renderer.ts'
import { Camera } from '../app/camera.ts'
const full = (w, h) => ({ left: 0, top: 0, right: w, bottom: h })
async function generated(w, h, fn, opts = {}, params = {}) {
  const a = await open([input('test_height.pgm', pgm(w, h, fn))])
  return makeMesh(a.engine, full(w, h), { ...a.settings, ...opts }, { ...defaultMesh(), ...params })
}
test('a sampled preview cannot remove native vertices from a grid mesh', async () => {
  const w = 1200,
    h = 960
  const a = await open([
    input(
      'test_height.pgm',
      pgm(w, h, () => 5),
    ),
  ])
  const display = await makeCloud(a.engine, full(w, h), a.settings)
  assert.equal(display.step, 2)
  const p = await makeMesh(a.engine, full(w, h), a.settings, defaultMesh())
  assert.equal(p.step, 1)
  assert.equal(p.sampled, w * h)
  assert.equal(p.mesh.faces.length, 6 * (w - 1) * (h - 1))
  assert.equal(p.mesh.edits, undefined)
  assert.deepEqual([...p.origin.slice(-2)], [w - 1, h - 1])
})
test('triangles never cross jumps, holes, absent rows or clipping masks', async () => {
  const fn = (x, y) => (x === 4 && y === 4 ? 0 : x < 6 ? 40 : 220)
  const a = await generated(12, 10, fn, { missing: 0 }, { smooth: 'bilateral' })
  const faces = a.mesh.faces
  assert.equal(faces.length, (10 * 9 - 4) * 6)
  assert.equal(a.mesh.edits, undefined)
  for (let k = 0; k < faces.length; k += 3) {
    const z = a.xyz[faces[k] * 3 + 2]
    assert.equal(z, a.xyz[faces[k + 1] * 3 + 2])
    assert.equal(z, a.xyz[faces[k + 2] * 3 + 2])
  }
  const b = await generated(12, 10, fn, { floor: 20 }, { smooth: 'median', fill: true })
  assert.deepEqual(a.mesh.faces, b.mesh.faces)
  assert.equal(b.mesh.edits, undefined)
  const c = await generated(
    7,
    7,
    (x, y) => (y === 3 || x === 0 ? 0 : 55),
    { missing: 0 },
    { fill: true },
  )
  assert.equal(c.mesh.edits, undefined)
  assert.equal(c.mesh.faces.length, 5 * 4 * 6)
})
test('smooth only from original returns. Isolated fill is explicitly identified on disk, ignored for raw remeasurement', async () => {
  const fn = (x, y) => (x === 4 && y === 4 ? 0 : 50 + ((x + y) % 3))
  const a = await generated(10, 11, fn, { missing: 0 }, { smooth: 'median', fill: true, jump: 4 })
  const changes = a.mesh.edits
  assert.equal(changes.filled, 1)
  assert.ok(changes.smoothed > 20)
  assert.equal(changes.codes.at(-1), 2)
  assert.equal(changes.raw.at(-1), 0)
  assert.equal(a.mesh.faces.length, 9 * 10 * 6)
  const file = plyBlob(a, new Uint8Array(a.xyz.length))
  const reopened = await open([input('mesh.ply', file)])
  assert.ok(reopened.ds.derived)
  const v = await makeMesh(reopened.engine, full(0, 0), reopened.settings, defaultMesh())
  assert.deepEqual(v.xyz, a.xyz)
  assert.deepEqual(v.mesh.faces, a.mesh.faces)
  assert.deepEqual(v.mesh.edits, changes)
  const raw = await makeCloud(reopened.engine, full(0, 0), reopened.settings)
  const restored = ply(await originals(reopened.engine.points).arrayBuffer())
  assert.equal(raw.sampled, 109)
  assert.deepEqual(restored.xyz, raw.xyz)
  for (let i = 0; i < 109; i++) {
    const [x, y, z] = raw.xyz.subarray(i * 3, i * 3 + 3)
    assert.equal(z, fn(x, y))
  }
  const even = await generated(12, 12, fn, { missing: 0 }, { smooth: 'bilateral', fill: true, jump: 4 })
  assert.equal(even.mesh.edits.filled, 1)
  assert.ok(even.mesh.edits.smoothed > 0)
  const holes = await generated(
    7,
    7,
    (x, y) => ((x === 3 || x === 4) && y === 2 ? 0 : 55),
    { missing: 0 },
    { fill: true },
  )
  assert.equal(holes.mesh.edits, undefined)
})
test('step-adjacent isolated drops stay empty even with interpolation on', async () => {
  const a = await generated(
    10,
    10,
    (x, y) => (x === 4 && y === 4 ? 0 : x > 4 ? 70 : 50),
    { missing: 0 },
    { jump: 5, fill: true },
  )
  assert.equal(a.mesh.edits, undefined)
  assert.equal(a.sampled, 99)
})
test('large X separations and reversed X direction do not turn into spurious faces', async () => {
  const a = await open([
    input('A_R.tiff', tiff({ width: 8, height: 3, values: new Array(24).fill(5) })),
    input(
      'A_X.tiff',
      tiff({
        width: 8,
        height: 3,
        values: Array.from({ length: 24 }, (_, i) => [40, 39, 38, 37, 4, 3, 2, 1][i % 8]),
      }),
    ),
  ])
  const p = await makeMesh(a.engine, full(8, 3), a.settings, defaultMesh())
  assert.equal(p.mesh.faces.length, 6 * 2 * 6)
  for (let k = 0; k < p.mesh.faces.length; k += 3) {
    const [u, v, w] = p.mesh.faces.slice(k, k + 3).map(i => i * 3)
    const x = p.xyz
    const normal = (x[v] - x[u]) * (x[w + 1] - x[u + 1]) - (x[v + 1] - x[u + 1]) * (x[w] - x[u])
    assert.ok(normal > 0)
  }
  await assert.rejects(
    makeMesh(a.engine, full(8, 3), a.settings, { ...defaultMesh(), fill: true }),
    /逐点 X/,
  )
  await assert.rejects(makeMesh(a.engine, full(8, 3), a.settings, { ...defaultMesh(), jump: 0 }), /参数/)
  await assert.rejects(
    makeMesh(a.engine, full(8, 3), a.settings, defaultMesh(), () => {
      throw new Error('stop')
    }),
    /stop/,
  )
})
test('reindexed OBJ faces use live vertices, with negative references, texture indices and invalid data', async () => {
  const text = 'v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 1\nf -4/1 -3/2 -2/3 -1/4'
  const a = await open([input('cube.obj', text)])
  assert.equal(a.ds.faces, 2)
  const p = await makeMesh(a.engine, full(0, 0), { ...a.settings, ceiling: 0 }, defaultMesh())
  assert.deepEqual([...p.mesh.faces], [0, 1, 2])
  assert.equal(p.sampled, 3)
  await assert.rejects(open([input('bad.obj', text.replace('-2/3', '80/3'))]), /越界/)
  const bad =
    'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n1 2 3\n1 2 4\n2 3 4\n3 0 1 2\n'
  assert.equal(ply(asText(bad)).mesh.faces.length, 3)
  assert.throws(() => ply(asText(bad.replace('3 0 1 2', '3 0 1 3'))), /越界/)
})
test('ASCII and binary STL, including a solid prefix, retain vertex order and reject incomplete geometry', async () => {
  const text =
    'solid test\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 5 0 0\nvertex 0 2 0\nendloop\nendfacet\nendsolid test'
  const out = await open([input('piece.stl', text)])
  const bin = new ArrayBuffer(134),
    v = new DataView(bin)
  new Uint8Array(bin).set(new TextEncoder().encode('solid'))
  v.setUint32(80, 1, true)
  v.setFloat32(108, 5, true)
  v.setFloat32(124, 2, true)
  assert.equal(out.ds.faces, 1)
  assert.deepEqual(stl(bin).xyz, out.engine.points.xyz)
  assert.throws(() => stl(bin.slice(0, -1)), /STL/)
  assert.throws(() => stl(asText(text.replace('vertex 5 0 0', ''))), /STL/)
})
test('software rasterizer clips triangles, interpolates colors and resolves depth, camera ignores isolated vertices', () => {
  const p = new Float32Array([-1, -1, 0, 6, 0, 0, 0, 6, 0, 0, 0, 0.5, 4, 0, 0.5, 0, 4, 0.5])
  const colors = Uint8Array.from([0, 255, 0, 0, 255, 0, 0, 255, 0, 255, 0, 0, 128, 0, 0, 0, 0, 255])
  const depth = new Float32Array(36).fill(-Infinity)
  const pixels = new Uint8ClampedArray(36 * 4)
  drawTriangles(6, 6, p, Uint32Array.from([3, 4, 5, 0, 1, 2]), colors, depth, pixels)
  assert.equal(depth[7], 0.5)
  assert.equal(depth[35], -Infinity)
  assert.deepEqual([...pixels.subarray(28, 32)], [160, 0, 64, 255])
  const camera = new Camera(
    Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    Uint32Array.from([0, 1, 2]),
  )
  camera.preset('front')
  const pose = camera.pose(500, 500)
  assert.equal(camera.pick(camera.project(0, pose), pose), 0)
})

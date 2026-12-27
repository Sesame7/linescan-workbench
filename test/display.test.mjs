import assert from 'node:assert/strict'
import test from 'node:test'
import { Camera, checkedCamera } from '../app/camera.ts'
import { shadeDepth } from '../app/depth-light.ts'

const positions = () =>
  new Float32Array([-0.04, -0.5, 0, 0.04, -0.5, 0, -0.04, 0.5, 0, 0.04, 0.5, 0, 0.01, -0.06, 0.01])
test('long-axis fitting uses the available viewport without changing world coordinates', () => {
  const p = positions()
  const c = new Camera(p)
  const before = c.pose(1200, 600).scale
  c.fitLongAxis(1200, 600)
  assert.equal(c.turn, 1)
  assert.ok(c.pose(1200, 600).scale > before * 1.7)
  c.preset('front')
  const scene = c.pose(1200, 600)
  assert.ok(c.project(2, scene).x > c.project(0, scene).x + 900)
  const another = new Camera(p)
  another.matchAngle(c)
  assert.deepEqual(another.pose(1200, 600), scene)
  assert.deepEqual(p, positions())
  const phone = new Camera(p)
  phone.fitLongAxis(430, 840)
  assert.equal(phone.turn, 0)
  const square = new Camera(new Float32Array([-0.5, -0.45, 0, 0.5, 0.45, 0]))
  square.fitLongAxis(1200, 600)
  assert.equal(square.turn, 0)
})

test('all quarter turns preserve picking, pivot alignment and camera round trips', () => {
  const c = new Camera(positions())
  const legacy = c.snapshot()
  assert.equal(legacy.turn, undefined)
  for (const turn of [1, 2, 3, 0]) {
    c.preset('angle')
    c.orient(turn)
    const v = c.pose(1200, 800)
    for (let k = 0; k < 5; k++) assert.equal(c.pick(c.project(k, v), v), k)
    c.pivot = c.vertices.slice(12, 15)
    const pivot = c.project(4, v)
    c.rotate(0.3, -0.02)
    const next = c.project(4, c.pose(1200, 800))
    assert.ok(Math.hypot(pivot.x - next.x, pivot.y - next.y) < 1e-5)
    const other = new Camera(c.vertices)
    other.restore(c.snapshot())
    assert.deepEqual(c.pose(900, 520), other.pose(900, 520))
    other.restore(legacy)
    assert.equal(other.turn, 0)
    assert.deepEqual(other.snapshot(), legacy)
  }
  for (const turn of [null, '1', 4, 0.5, -2])
    assert.throws(() => checkedCamera({ ...legacy, turn }), /视角/)
})

test('screen-space lighting darkens recesses while leaving depth, flat surfaces and holes intact', () => {
  const w = 64,
    h = 48
  const depth = new Float32Array(w * h).fill(0.22)
  const rgba = new Uint8ClampedArray(4 * w * h).fill(160)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (x >= 28) depth[i] = 0.1
      if (y < 9) {
        depth[i] = -Infinity
        rgba.fill(0, 4 * i, 4 * i + 4)
      } else rgba[i * 4 + 3] = 255
    }
  }
  const saved = depth.slice()
  shadeDepth(depth, rgba, w, h, 800)
  const at = (x, y) => rgba[(x + y * w) * 4]
  assert.ok(at(28, 22) < 135)
  assert.ok(at(28, 22) < at(33, 22))
  assert.equal(at(43, 22), 160)
  assert.equal(at(7, 12), 160)
  assert.equal(at(28, 8), 0)
  assert.ok(rgba.every((v, i) => i % 4 !== 3 || v === (i < w * 9 * 4 ? 0 : 255)))
  assert.deepEqual(depth, saved)
})

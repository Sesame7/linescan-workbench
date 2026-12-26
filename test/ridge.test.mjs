import test from 'node:test'
import assert from 'node:assert/strict'
import { pgm, input, open, npy } from './helpers.mjs'
import { defaultSurface, inspectSurface, checkedSurface } from '../app/surface.ts'
import { surfaceCSV } from '../app/surface-output.ts'
import { makePlan, readPlan } from '../app/plan.ts'

const w = 200,
  h = 140
const stripe = (x, y) =>
  180 - (x > 30 && x < 170 && Math.abs(y - 55 - Math.round(x * 0.15)) <= 2 ? 80 : 0)
function spec(vertical = false) {
  return {
    ...defaultSurface(),
    channel: 'image',
    baseline: vertical ? 'ridgeY' : 'ridgeX',
    sign: 'negative',
    ridge: { radius: 12, span: 64 },
    box: { left: 0, top: 0, right: vertical ? h : w, bottom: vertical ? w : h },
    minimum: 64,
    tolerance: 22,
    minValid: 80,
  }
}
async function examine(fn, vertical = false, extra = {}) {
  const image = vertical ? pgm(h, w, (x, y) => fn(y, x)) : pgm(w, h, fn)
  const { engine, ds, settings } = await open([input('sensor.pgm', image)])
  const job = { settings, scale: {}, spec: { ...spec(vertical), ...extra } }
  const result = await inspectSurface(engine, job)
  return { result, job, ds }
}

test('two-sided contrast ignores step edges, slow ramps and short marks', async () => {
  for (const fn of [
    (x, y) => 120 + (y > 70 ? 75 : 0),
    (x, y) => 100 + y,
    (x, y) => 130 + Math.floor(x / 2),
  ]) {
    const { result: s } = await examine(fn)
    assert.equal(s.count, 0)
    assert.equal(s.min, 0)
    assert.equal(s.max, 0)
    assert.equal(s.valid, w * (h - 24))
    assert.equal(s.inputValid, w * h)
    assert.ok(Number.isNaN(s.delta[0]))
  }
  const { result } = await examine((x, y) => 180 - (x > 30 && x < 55 && Math.abs(y - 55) <= 2 ? 80 : 0))
  assert.equal(result.count, 0)
  assert.ok(result.small > 0)
  assert.equal(
    result.mask.reduce((a, b) => a + b),
    0,
  )
})

test('slanted mark response is invariant under transpose; polarity inverts on intensity reversal', async () => {
  const { result: a, ds, job } = await examine(stripe)
  const { result: b } = await examine(stripe, true)
  const { result: c } = await examine((x, y) => 255 - stripe(x, y), false, { sign: 'positive' })
  assert.equal(a.count, 1)
  assert.equal(a.spots[0].peak, -80)
  assert.equal(b.flagged, a.flagged)
  assert.deepEqual(
    c.spots.map(p => p.box),
    a.spots.map(p => p.box),
  )
  for (let i = 0; i < w * h; i++) {
    const j = (i % w) * h + Math.floor(i / w)
    assert.ok(Object.is(a.delta[i], b.delta[j]))
    assert.equal(a.mask[i], b.mask[j])
    if (Number.isFinite(a.delta[i])) assert.ok(Math.abs(a.delta[i] + c.delta[i]) < 1e-10)
  }
  const saved = makePlan(ds, job.settings, {}, { kind: 'surface', spec: job.spec })
  assert.deepEqual(readPlan(JSON.stringify(saved), ds).action.spec, job.spec)
  const csv = await surfaceCSV(ds, job, a).text()
  assert.match(csv, /background_distance_px,min_span_px/)
  assert.match(csv, /,12,64/)
  const { result: reverse } = await examine(stripe, false, { sign: 'positive' })
  assert.equal(reverse.count, 0)
  const { result: auto } = await examine(stripe, false, { tolerance: null })
  assert.equal(auto.count, 1)
  assert.equal(auto.threshold, 0)
})
test('height contrast keeps missing positions unmeasured and converts the signal once', async () => {
  const values = Float64Array.from({ length: w * h }, (_, i) => 1e9 + stripe(i % w, Math.floor(i / w)))
  const index = 70 * w + 100
  values[index] = NaN
  const { engine, settings } = await open([input('range.npy', npy('<f8', [h, w], values))])
  const s = await inspectSurface(engine, {
    settings,
    scale: { z: 0.25 },
    spec: { ...spec(), channel: 'height', tolerance: 6 },
  })
  assert.equal(s.unit, 'mm')
  assert.equal(s.spots[0].peak, -20)
  assert.ok(Number.isNaN(s.delta[index]))
  assert.equal(s.mask[index], 0)
  assert.equal(s.inputValid, w * h - 1)
  assert.equal(s.valid, w * (h - 24) - 1)
  const { ds } = await examine(stripe)
  for (const ridge of [
    undefined,
    {},
    { radius: 1, span: 1 },
    { radius: 76, span: 1 },
    { radius: 10, span: 201 },
    { radius: 12, span: 0.1 },
  ]) {
    assert.throws(() => checkedSurface(ds, { ...spec(), ridge }), /距离|跨度|窄/)
  }
})
test('missing sensor lines and columns cannot form a connected path', async () => {
  const file = new Float64Array(w * h).fill(100)
  for (let y = 60; y < 66; y++) for (let x = 0; x < w; x++) file[y * w + x] = 25
  for (let y = 0; y < h; y++) file[y * w + 92] = NaN
  const { engine, settings } = await open([input('range.npy', npy('<f8', [h, w], file))])
  const s = await inspectSurface(engine, { settings, scale: {}, spec: { ...spec(), channel: 'height' } })
  assert.equal(s.count, 2)
  assert.ok(s.spots.every(p => p.box.right <= 92 || p.box.left > 92))
})

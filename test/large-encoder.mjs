import { input, open } from './helpers.mjs'
import { inspectTiming, defaultTiming } from '../app/timing.ts'
import { makeCloud } from '../app/cloud.ts'
import { originals } from '../app/ply-output.ts'
import assert from 'node:assert/strict'
const w = 2048,
  h = 1024,
  N = w * h,
  goal = 1920 * h
const values = new Float32Array(N)
for (let i = 0; i < N; i++) values[i] = -3 + Math.min(i % w, 500) / 1000
const blob = new Blob(['Pf\n' + w + ' ' + h + '\n-1.0\n', values])
const count = i => 1_112_007_008_100 - 5 * i - Math.floor((i * i) / 150)
const log = 'line,encoder\n' + Array.from({ length: h }, (_, i) => i + ',' + count(i)).join('\n')
const { engine, ds, settings } = await open([input('axis.pfm', blob), input('axis.timing.csv', log)])
assert.equal(ds.cols, w)
assert.equal(ds.rows, h)
const spec = {
  ...defaultTiming(),
  scale: 0.001,
  sampling: { kind: 'ply', box: { top: 0, bottom: h, left: 64, right: w - 64 } },
}
const job = { spec, source: { settings, scale: { column: 0.0075, z: 0.125 } }, bytes: 180 * 1024 * 1024 }
const t = performance.now()
const { measured } = await inspectTiming(engine, job)
const t1 = performance.now()
const q = await open([input('station.ply', measured.ply)])
const t2 = performance.now()
const c = await makeCloud(q.engine, {}, q.settings)
assert.equal(q.ds.totalPoints, goal)
assert.equal(c.xyz.length, 1100000 * 3)
for (let k = 0; k < c.sourceIds.length; k++) {
  const i = c.sourceIds[k],
    line = Math.floor(i / 1920),
    col = 64 + (i % 1920)
  assert.equal(c.trace.pixels[2 * k], col)
  assert.equal(c.trace.pixels[2 * k + 1], line)
  assert.equal(c.trace.pulses[k], count(line))
  assert.equal(c.xyz[3 * k], col * 0.0075)
  assert.equal(c.xyz[3 * k + 1], (count(0) - count(line)) * 0.001)
  assert.equal(c.xyz[3 * k + 2], values[col] * 0.125)
}
const full = originals(q.engine.points)
assert.equal(full.size, measured.ply.size)
console.log(
  'verified points / screen / bytes',
  q.ds.totalPoints,
  c.sampled,
  full.size,
  'ms',
  Math.round(t1 - t),
  Math.round(t2 - t1),
  Math.round(performance.now() - t2),
  'rss',
  Math.round(process.memoryUsage.rss() / 1048576),
)
assert.ok(Buffer.from(await full.arrayBuffer()).equals(Buffer.from(await measured.ply.arrayBuffer())))
await assert.rejects(
  inspectTiming(engine, { ...job, spec: { ...spec, sampling: { kind: 'ply' } }, bytes: 0 }),
  /200/,
)
console.log('overflow guarded')

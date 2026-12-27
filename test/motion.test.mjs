import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync, unzipSync } from 'fflate'
import { motionSample, pulsesAt, samplingCondition } from '../scripts/motion-sample.mjs'
import { input, open } from './helpers.mjs'
import { inspectTiming, checkTiming } from '../app/timing.ts'
import { resample, travel } from '../app/motion.ts'
import { readPlan } from '../app/plan.ts'
import { evaluate } from '../app/batch.ts'
import { npy, asNpy } from '../app/numeric.ts'
import { checkedScale, checkedSettings } from '../app/scale.ts'
import { extract } from '../app/extract.ts'
import { original } from '../app/cut.ts'
import { projectIdentity, evidence } from '../app/evidence.ts'

const suite = zipSync(motionSample(), { level: 1 })
const text = readFileSync('docs/plans/variable-feed.lsw.json', 'utf8')
const bytes = 192 * 1024 * 1024
const init = async (id = 0) => {
  const state = await open([input('feed.zip', suite)], id)
  const { ds, settings } = state
  const plan = readPlan(text, ds)
  const job = {
    spec: plan.action.spec,
    source: { settings: { ...settings, ...plan.settings }, scale: plan.scale },
    bytes,
  }
  return { ...state, plan, job }
}
const reopen = npz => open([input('result.npz', npz)])
const entries = async npz => unzipSync(new Uint8Array(await npz.arrayBuffer()))
const array = (files, key) => npy(files[key + '.npy'].slice().buffer).data

// Read the holes from the actual measured centreline, independently of the encoder.
function spacing(z) {
  let start
  const runs = []
  for (let y = 0; y < 1280; y++) {
    if (z[240 * y + 120] === 0) start ??= y
    else if (start !== undefined) {
      runs.push((start + y - 1) / 2)
      start = undefined
    }
  }
  const centers = runs.slice(1)
  assert.equal(centers.length, 8)
  return centers.slice(1).map((v, i) => (v - centers[i]) / 10)
}
test('variable-speed counterbores regain the true 16 mm spacing, also in reverse', async () => {
  for (const id of [0, 1]) {
    const { engine, job } = await init(id)
    const sign = id ? -1 : 1
    const r = await inspectTiming(engine, job)
    assert.equal(r.bad, 640)
    assert.equal(r.uniform, false)
    assert.deepEqual(r.travel, { min: 0.05, max: 0.15, span: 127.9, sign })
    const { npz, ...summary } = r.sampled
    assert.deepEqual(summary, { rows: 1280, repeated: 160, missed: 0, maxError: 0.05 })
    const { ds } = await reopen(npz)
    const m = ds.cut.motion
    assert.deepEqual(ds.cut.scale, { pitch: 0.1, z: 1, column: 0.1 })
    assert.equal(m.sign, sign)
    const files = await entries(npz)
    const z = array(files, 'height'),
      raw = new Float32Array(1280 * 240)
    for (let i = 0; i < 8; i++) raw.set((await engine.layer(i + 41, 'height')).data, i * 240 * 160)
    const before = spacing(raw)
    assert.deepEqual([Math.min(...before), Math.max(...before)], [10.65, 24])
    const after = spacing(z)
    assert.deepEqual([Math.min(...after), Math.max(...after)], [15.95, 16.05])
    const errors = array(files, 'error_mm')
    for (let i = 0; i < 1280; i++) {
      const src = m.line[i]
      assert.equal(m.pulse[i], 8501 + sign * pulsesAt(src))
      assert.ok(Math.abs(errors[i] - (pulsesAt(src) - 10 * i) / 100) < 1e-12)
      assert.deepEqual(
        z.subarray(i * 240, (i + 1) * 240),
        Float64Array.from(raw.subarray(src * 240, (src + 1) * 240)),
      )
    }
  }
})

test('source row, frame and physical Y survive scoped sampling, channel lag and a second crop', async () => {
  const { engine, job } = await init()
  job.source.settings.offset = 13
  job.spec.sampling.box = { top: 107, bottom: 1159, left: 6, right: 214 }
  const r = await inspectTiming(engine, job)
  const a = await reopen(r.sampled.npz)
  const box = { top: 23, bottom: 930, left: 2, right: 199 }
  const npz = await extract(a.engine, { settings: a.settings, scale: a.ds.cut.scale, box })
  const b = await reopen(npz)
  const { cut } = b.ds
  assert.equal(cut.lag, 13)
  assert.equal(cut.motion.origin, 8501 + pulsesAt(107))
  assert.deepEqual(cut.box, { ...box, left: 8, right: 205 })
  const data = await entries(npz)
  const columns = Object.fromEntries(
    ['line', 'frame', 'row', 'height_frame', 'height_row', 'image', 'height', 'y_mm', 'error_mm'].map(
      k => [k, array(data, k)],
    ),
  )
  for (let y = 0; y < cut.motion.line.length; y++) {
    const src = columns.line[y]
    assert.equal(src, a.ds.cut.motion.line[y + box.top])
    assert.equal(columns.y_mm[y], (y + box.top) * 0.1)
    for (const depth of [false, true]) {
      const k = src + (depth ? 13 : 0)
      const frame = 41 + Math.floor(k / 160),
        row = k % 160
      const prefix = depth ? 'height_' : ''
      assert.equal(columns[prefix + 'frame'][y], frame)
      assert.equal(columns[prefix + 'row'][y], row)
      assert.deepEqual(original(cut, y, depth), { frame, row })
      const channel = depth ? 'height' : 'image'
      const raw = (await engine.layer(frame, channel)).data
      assert.deepEqual(
        columns[channel].subarray(y * 197, y * 197 + 197),
        Float64Array.from(raw.subarray(row * 240 + 8, row * 240 + 205)),
      )
    }
  }
  assert.equal(checkedScale({}, b.ds).pitch, 0.1)
  assert.throws(() => checkedScale({ pitch: 0.2 }, b.ds), /编码器/)
  assert.throws(() => checkedSettings({ ...b.settings, offset: 1 }, b.ds), /采集参数/)
  assert.throws(() => checkTiming(job.spec, b.ds), /原始扫描/)
})

test('narrow tolerance leaves unmatched lines empty and stale mapping vectors fail closed', async () => {
  const { engine, job } = await init()
  job.spec.sampling.tolerance = 0.02
  const { sampled } = await inspectTiming(engine, job)
  assert.equal(sampled.missed, 320)
  assert.equal(sampled.repeated, 0)
  const { ds } = await reopen(sampled.npz)
  const data = await entries(sampled.npz)
  for (const key of [
    'line',
    'source_encoder',
    'frame',
    'row',
    'height_frame',
    'height_row',
    'error_mm',
  ]) {
    assert.equal(array(data, key).filter(Number.isNaN).length, 320)
  }
  const blank = ds.cut.motion.line.findIndex(Number.isNaN)
  for (const key of ['image', 'height']) {
    const samples = array(data, key)
    assert.ok(samples.subarray(240 * blank, 240 * (blank + 1)).every(Number.isNaN))
  }
  for (const [key, idx, value, reason] of [
    ['line', 5, 0, /来源/],
    ['source_encoder', 2, 8000, /来源/],
    ['height_row', 2, 19, /不一致/],
    ['error_mm', 1, 3, /不一致/],
    ['image_flags', 240 * blank, 0, /未匹配行/],
  ]) {
    const a = array(data, key)
    a[idx] = value
    const dims = key === 'image_flags' ? [1280, 240] : [1280]
    const altered = new Uint8Array(await asNpy(a, dims).arrayBuffer())
    await assert.rejects(reopen(zipSync({ ...data, [key + '.npy']: altered }, { level: 1 })), reason)
  }
})

test('invalid trajectories block derived images even when the user forces nominal parameters', async () => {
  const { engine, job, plan } = await init(2)
  const r = await inspectTiming(engine, job)
  assert.match(r.travel, /停滞/)
  assert.equal(r.sampled, undefined)
  assert.ok(!(await evaluate(engine, plan, bytes)).npz)
  const log = pattern =>
    new File(
      [
        'line,timestamp_us,encoder\n' +
          Array.from({ length: 1280 }, (_, i) => pattern(i, i * 200, 100 + i * 10)).join('\n'),
      ],
      'lines.csv',
    )
  for (const [file, why] of [
    [log((i, t, p) => (i === 1 ? '' : [i, t, p])), /每行/],
    [log((i, t, p) => [i === 1 ? 0 : i, t, p]), /行号/],
    [log((i, t, p) => [i, i === 56 ? 0 : t, p]), /时钟/],
    [log((i, t, p) => [i, t, i === 54 ? '' : p]), /计数/],
    [log((i, t, p) => [i, t, i === 54 ? p - 20 : p]), /停滞或反向/],
  ]) {
    const report = await inspectTiming(engine, { ...job, file })
    assert.match(report.travel, why)
    assert.equal(report.sampled, undefined)
  }
  const { engine: inverse } = await init(1)
  const conflict = await inspectTiming(inverse, { ...job, spec: { ...job.spec, direction: 1 } })
  assert.match(conflict.travel, /方向/)
  assert.ok(!conflict.sampled)
})

test('ties select the earlier sample, truncation never extrapolates and sensor counts stay continuous', () => {
  const spec = samplingCondition()
  const seq = () => Float64Array.from({ length: 9 }, (_, i) => i)
  const records = {
    index: seq(),
    counter: seq(),
    encoder: seq().map(i => i * 20),
    length: 9,
    skipped: 0,
  }
  const path = travel(records, spec, 9)
  const box = { left: 0, right: 1, top: 0, bottom: 9 }
  spec.sampling.tolerance = 0.1
  assert.deepEqual(
    [...resample(records, spec, path, 9, box).line],
    [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8],
  )
  spec.sampling.pitch = 0.17
  assert.equal(resample(records, spec, path, 9, box).line.length, 10)
  records.counter[4] += 1
  assert.match(travel(records, spec, 9), /行号/)
})

test('timing plans preserve mapping only in capable versions, also when report attachments are disabled', async () => {
  const { engine, job, ds, plan } = await init()
  assert.throws(() => readPlan(text.replace('plan-4', 'plan-2'), ds), /版本/)
  assert.throws(() => checkTiming({ ...job.spec, scale: null }, ds), /脉冲当量/)
  for (const q of [
    { pitch: 0, tolerance: 0 },
    { pitch: 0.1, tolerance: 0.201 },
    { pitch: 0.1, tolerance: -1 },
  ]) {
    assert.throws(() => checkTiming({ ...job.spec, sampling: q }, ds), /行距|偏差/)
  }
  const r = await evaluate(engine, plan, 0)
  assert.equal(r.status, 'over')
  assert.match(r.note, /重复 160/)
  assert.ok(!r.npz)
  const result = await evaluate(engine, plan, bytes)
  assert.ok(result.npz)
  const mapped = await reopen(result.npz)
  const other = await init(1)
  const reversed = await reopen((await inspectTiming(other.engine, other.job)).sampled.npz)
  const mark = async ({ engine, settings }) =>
    evidence(engine, {
      settings,
      scale: { column: 0.1 },
      focus: {
        kind: 'box',
        channel: 'image',
        box: { left: 3, right: 28, top: 200, bottom: 205 },
        pins: [],
      },
    })
  assert.notEqual(await projectIdentity(mapped.engine), await projectIdentity(reversed.engine))
  assert.notEqual((await mark(mapped)).digest, (await mark(reversed)).digest)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { motionSample, pulsesAt } from '../scripts/motion-sample.mjs'
import { input, open } from './helpers.mjs'
import { inspectTiming } from '../app/timing.ts'
import { readPlan, makePlan } from '../app/plan.ts'
import { evaluate } from '../app/batch.ts'
import { ply } from '../app/points.ts'
import { plyBlob, originals } from '../app/ply-output.ts'
import { scanRecord } from '../app/scan-vertices.ts'
import { checkedScale } from '../app/scale.ts'
import { makeCloud } from '../app/cloud.ts'
import { projectIdentity } from '../app/evidence.ts'
import { measurementCSV } from '../app/measurement-csv.ts'

const bytes = 128 * 1024 * 1024
const fixture = input('sample.zip', zipSync(motionSample(), { level: 1 }))
const recipe = readFileSync('docs/plans/encoder-cloud.lsw.json', 'utf8')
const init = async (id = 0) => {
  const state = await open([fixture], id)
  const plan = readPlan(recipe, state.ds)
  const job = {
    spec: plan.action.spec,
    source: { settings: { ...state.settings, ...plan.settings }, scale: plan.scale },
    bytes,
  }
  return { ...state, job, plan }
}
const reopen = file => open([input('trace.ply', file)])

test('every raw height travels with its acquisition position, never the nominal or display pitch', async () => {
  const { engine, job } = await init()
  job.source.settings.pitch = 7
  job.source.settings.step = 4
  const r = await inspectTiming(engine, job)
  assert.equal(r.sampled, undefined)
  const { ply: file, ...coverage } = r.measured
  assert.deepEqual(coverage, { points: 307200, total: 307200, rows: 1280, empty: 0 })
  const out = await reopen(file)
  assert.equal(out.ds.encoderScan, true)
  assert.deepEqual(checkedScale({}, out.ds), { xyz: 1 })
  assert.throws(() => checkedScale({ xyz: 2 }, out.ds), /毫米/)
  const p = out.engine.points
  const { pulses, pixels, basis } = p.trace
  for (let f = 0; f < 8; f++) {
    const a = (await engine.layer(f + 41, 'height')).data
    for (let k = 0; k < a.length; k++) {
      const j = f * a.length + k,
        line = Math.floor(j / 240),
        col = j % 240
      assert.equal(pulses[j], 8501 + pulsesAt(line))
      assert.equal(pixels[2 * j], col)
      assert.equal(pixels[2 * j + 1], line)
      assert.equal(p.xyz[3 * j], col * 0.1)
      assert.equal(p.xyz[3 * j + 1], pulsesAt(line) * 0.01)
      assert.equal(p.xyz[3 * j + 2], a[k])
    }
    assert.deepEqual(scanRecord(basis, f * 160 + 159), { frame: f + 41, row: 159 })
  }
  const copy = await reopen(originals(p))
  assert.equal(await projectIdentity(out.engine), await projectIdentity(copy.engine))
})

test('filtered subranges retain signed source pulses and lag; a second PLY keeps point provenance', async () => {
  const { engine, job } = await init(1)
  const box = { top: 623, bottom: 854, left: 113, right: 135 }
  job.spec.sampling.box = box
  Object.assign(job.source.settings, { offset: 8, floor: 2, ceiling: 2.9 })
  const r = await inspectTiming(engine, job)
  const { measured } = r
  assert.equal(measured.total, 231 * 22)
  assert.ok(measured.points > 0 && measured.points < measured.total)
  assert.ok(measured.empty > 0)
  const out = await reopen(measured.ply)
  const cloud = await makeCloud(out.engine, box, { ...out.settings, floor: 2.4 })
  assert.ok(cloud.sampled > 0 && cloud.sampled < measured.points)
  const rgb = Uint8Array.from(cloud.xyz, (_, i) => i % 255)
  const p = ply(await plyBlob(cloud, rgb).arrayBuffer())
  assert.deepEqual(p.rgb, rgb)
  assert.equal(p.trace.basis.sign, -1)
  for (let i = 0; i < cloud.sampled; i++) {
    const line = p.trace.pixels[i * 2 + 1],
      col = p.trace.pixels[i * 2]
    const raw = cloud.sourceIds[i]
    assert.equal(line, out.engine.points.trace.pixels[2 * raw + 1])
    assert.equal(col, out.engine.points.trace.pixels[2 * raw])
    assert.equal(p.trace.pulses[i], 8501 - pulsesAt(line))
    const loc = scanRecord(p.trace.basis, line)
    assert.equal(loc.frame, 41 + Math.floor((line + 8) / 160))
    const src = await engine.layer(loc.frame, 'height')
    assert.equal(p.xyz[3 * i + 2], src.data[loc.row * 240 + col])
    assert.equal(p.xyz[3 * i + 1], pulsesAt(line) * 0.01)
  }
  const { measured: summary } = await inspectTiming(engine, { ...job, bytes: 0 })
  assert.equal(summary.points, measured.points)
  assert.equal(summary.ply, undefined)
})

test('mapping corruption, absent scales, incompatible sampling modes and encoder stalls are rejected', async () => {
  const { engine, ds, plan, settings } = await init()
  const { action } = plan
  for (const scale of [{}, { column: 0.1 }, { z: 1 }]) {
    assert.throws(() => makePlan(ds, settings, scale, action), /标定/)
  }
  assert.throws(
    () =>
      makePlan(ds, settings, plan.scale, {
        ...action,
        spec: { ...action.spec, sampling: { kind: 'ply', pitch: 0.1 } },
      }),
    /等距取样参数/,
  )
  assert.throws(() => readPlan(recipe.replace('"ply"', '"other"'), ds), /未知行程输出/)
  const fail = await init(2)
  const row = await evaluate(fail.engine, plan, bytes)
  assert.equal(row.status, 'over')
  assert.ok(!row.ply && !row.npz)
  assert.match(row.note, /停滞/)
  plan.action.spec.sampling.box = { left: 100, right: 111, top: 2, bottom: 80 }
  const result = await evaluate(engine, plan, bytes)
  const data = await result.ply.arrayBuffer()
  const start = Buffer.from(data).indexOf('end_header\n') + 'end_header\n'.length
  for (const offset of [8, 32, 44, 52 + 24]) {
    const bad = data.slice(0)
    const view = new DataView(bad)
    if (offset === 76) view.setUint32(start + offset, 100, true)
    else view.setFloat64(start + offset, -8, true)
    assert.throws(() => ply(bad), /不一致/)
  }
})

test('equidistant caliper CSV distinguishes target locations from the measured row', async () => {
  const { engine, job } = await init()
  job.spec.sampling = { pitch: 0.1, tolerance: 0.05 }
  const { sampled } = await inspectTiming(engine, job)
  const { ds, settings } = await open([input('cut.npz', sampled.npz)])
  const marks = [481, 482].map(line => ({
    channel: 'height',
    line,
    col: 110,
    raw: { x: 110, y: line, z: 3 },
  }))
  const rows = measurementCSV(
    'space',
    'grid',
    { readings: [{ name: 'd', value: 0.1, unit: 'mm' }] },
    marks,
    ds,
    settings,
    ds.cut.scale,
  )
    .trim()
    .split('\r\n')
    .map(line => line.split(','))
  const [header, ...values] = rows
  assert.ok(values.every(row => row.length === header.length))
  const get = name => values.slice(1).map(row => Number(row[header.indexOf(name)]))
  assert.deepEqual(get('source_scan_line'), [641, 641])
  assert.deepEqual(get('source_frame'), [45, 45])
  assert.deepEqual(get('travel_mm'), [48.15, 48.15])
  assert.deepEqual(get('sampling_error_mm'), [0.05, -0.05])
})

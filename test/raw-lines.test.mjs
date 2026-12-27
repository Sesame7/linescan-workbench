import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { unzipSync, zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { rawRaster, checkedLayout, dimensions } from '../app/raw.ts'
import { rawLayout, readPlan } from '../app/plan.ts'
import { defaultTiming, inspectTiming } from '../app/timing.ts'
import { extract } from '../app/extract.ts'
import { rawFeed, rawFeedLayout } from '../scripts/raw-sample.mjs'
import { motionSample, pulsesAt, samplingCondition } from '../scripts/motion-sample.mjs'
import { input, open } from './helpers.mjs'

const bytes = 64 * 1024 * 1024
const text = readFileSync('docs/plans/raw-feed.lsw.json', 'utf8')
async function load(files, raw) {
  const engine = new Engine()
  await engine.index(files)
  const ds = await engine.open({ id: 0, raw })
  return { ds, engine }
}
const unpack = async b => unzipSync(new Uint8Array(await b.arrayBuffer()))
test('RAW line metadata and independent sidecar yield identical corrected pixels and travel', async () => {
  const data = rawFeed(),
    raw = rawLayout(text, data.byteLength)
  assert.deepEqual(raw, rawFeedLayout)
  const { engine, ds } = await load([input('sample.raw', data)], raw)
  const p = readPlan(text, ds)
  assert.match(p.schema, /plan-5$/)
  assert.deepEqual(ds.embedded, { clock: true, counter: true, encoder: true, us: true })
  const { sensor } = await engine.probe({ line: 805, col: 43 }, ds.defaults)
  assert.deepEqual(sensor, { clock: 1728000000161000, counter: 6805, encoder: 8501 + pulsesAt(805) })
  const result = await inspectTiming(engine, {
    bytes,
    spec: p.action.spec,
    source: { settings: ds.defaults, scale: p.scale },
  })
  const ext = await open([input('motion.zip', zipSync(motionSample('01-feed')))])
  const ref = await inspectTiming(ext.engine, {
    bytes,
    spec: samplingCondition(),
    source: { settings: ext.settings, scale: p.scale },
  })
  assert.deepEqual(result.travel, ref.travel)
  assert.equal(result.interval, 200)
  assert.equal(result.bad, 640)
  assert.equal(result.records, 1280)
  assert.match(await result.csv.text(), /6805,1728000000161000,161000,200,/)
  const a = await unpack(result.sampled.npz),
    b = await unpack(ref.sampled.npz)
  for (const f of ['height.npy', 'source_encoder.npy', 'error_mm.npy', 'y_mm.npy']) {
    assert.ok(a[f] && b[f] && Buffer.compare(a[f], b[f]) === 0, f)
  }
  const back = async blob => (await open([input('sample.npz', blob)])).ds.cut.motion
  assert.deepEqual((await back(result.sampled.npz)).line, (await back(ref.sampled.npz)).line)
  for (const mutate of [
    q => (q.prefix = 15),
    q => (q.fields.clock.type = 'u4'),
    q => (q.fields.little = true),
    q => delete q.fields.counter,
    q => delete q.fields,
  ]) {
    const a = JSON.parse(text)
    mutate(a.input.raw)
    assert.throws(() => readPlan(JSON.stringify(a), ds), /RAW/)
  }
})
const base = {
  cols: 2,
  format: 'u1',
  mode: 'image',
  little: true,
  skip: 0,
  prefix: 4,
  stride: 8,
  fields: { little: true, us: false, clock: { at: 0, type: 'u4' }, encoder: { at: 6, type: 'i2' } },
}
const spec = { ...defaultTiming(), native: true, scale: 0.01 }
const rows = (count, start = 0, stride = 8) => {
  const src = Buffer.alloc(count * stride)
  for (let r = 0; r < count; r++) {
    const i = r + start
    src.writeUInt32LE(80 * i, r * stride)
    src.writeUInt16LE(0x0359, r * stride + 4)
    src.writeInt16LE(5 * i - 100, r * stride + 6)
  }
  return src
}
test('embedded clocks across chunked RAW and separate frames retain original scan lines, including holes', async () => {
  const stride = 128 * 1024
  const { ds, engine } = await load([input('chunk.raw', rows(131, 0, stride))], { ...base, stride })
  assert.equal(ds.streamLines, 131)
  assert.equal(ds.rows, 128)
  const t = await inspectTiming(engine, { spec, bytes })
  assert.equal(t.records, 131)
  assert.equal(t.bad, 0)
  assert.equal(t.interval, 80)
  assert.equal(t.speed, null)
  assert.match(await t.csv.text(), /128,1,128,,10240,10240,80,540,5,/)
  const many = await load([input('frame_10.raw', rows(10)), input('frame_12.raw', rows(10, 20))], base)
  const q = await inspectTiming(many.engine, { spec, bytes })
  assert.equal(q.missing, 10)
  assert.equal(q.records, 20)
  // Last acquired row is 9. Row 20 is eleven intervals later.
  assert.match(await q.csv.text(), /20,12,0,,1600,1600,880,0,55,/)
  assert.equal(typeof q.travel, 'string')
})
test('packed pixels restart after every prefix and do not absorb the trailer', () => {
  const src = Uint8Array.of(0xcc, 0, 1, 0x23, 0x61, 0x45, 0xff, 0xff, 0, 2, 0x01, 0xf0, 0xff, 0xff, 0xfe)
  const r = rawRaster(src.buffer, {
    ...base,
    skip: 1,
    stride: 7,
    prefix: 2,
    format: 'p12',
    fields: { little: false, us: false, clock: { at: 0, type: 'u2' }, encoder: { at: 5, type: 'i2' } },
  })
  assert.deepEqual([...r.data], [0x123, 0x456, 1, 0xfff])
  assert.deepEqual([...r.acquisition.clock], [1, 2])
  assert.deepEqual([...r.acquisition.encoder], [-1, -2])
})
test('clock fields on a gray-only scan survive an original-value extraction without a counter', async () => {
  for (const us of [true, false]) {
    const raw = { ...base, fields: { ...base.fields, us } }
    const { engine, ds } = await load([input('gray.raw', rows(25))], raw)
    const cut = await extract(engine, {
      settings: ds.defaults,
      scale: {},
      box: { left: 0, right: 2, top: 3, bottom: 18 },
    })
    const restored = await open([input('crop.npz', cut)])
    assert.equal(restored.ds.embedded?.clock, true)
    const t = await inspectTiming(restored.engine, {
      spec: { ...spec, native: us ? 'us' : true },
      bytes,
    })
    assert.equal(t.records, 15)
    assert.equal(t.speed, us ? 625 : null)
    assert.equal(t.pulses, 5)
  }
})
test('per-line fields cannot overlap pixels or one another, exceed stride or integer precision', () => {
  const raw = { ...rawFeedLayout },
    fields = raw.fields
  for (const change of [
    { prefix: 0 },
    { prefix: -1 },
    { prefix: 25 },
    { prefix: 1.25 },
    { fields: { ...fields, clock: { at: 7, type: 'u2' } } },
    { fields: { ...fields, clock: { at: 980, type: 'u8' } } },
    { fields: { ...fields, encoder: { at: 17, type: 'u2' } } },
    { fields: { ...fields, clock: { at: 0, type: 'f4' } } },
    { fields: { ...fields, clock: null } },
    { fields: { ...fields, clock: undefined, encoder: undefined } },
  ]) {
    assert.throws(() => checkedLayout(64 + 984, { ...raw, ...change }))
  }
  const bytes = new ArrayBuffer(64 + 984)
  new DataView(bytes).setBigUint64(64, 2n ** 53n)
  assert.throws(() => rawRaster(bytes, raw), /精确/)
  assert.equal(dimensions(12, { ...base, fields: undefined, stride: 0 }).step, 6)
})

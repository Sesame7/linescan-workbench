import test from 'node:test'
import assert from 'node:assert/strict'
import { input, open, pgm } from './helpers.mjs'
import { extract } from '../app/extract.ts'
import { inspectFlat, flatCSV, flatProfile, readFlat } from '../app/flat-field.ts'
import { flatSample } from '../scripts/flat-sample.mjs'
import { readWindow } from '../app/window.ts'
import { unzipSync, zipSync } from 'fflate'

const demo = () => open(Object.entries(flatSample()).map(([name, bytes]) => input(name, bytes)))
const box = { left: 0, right: 1024, top: 0, bottom: 256 }
const spec = { light: { id: 3, start: 0 }, dark: { id: 1, start: 0 }, saturation: null, minimum: 20 }
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8)
const crop = async (e, b, flat) =>
  await extract(e, { box: b, settings: e.active.defaults, scale: {}, flat })
const again = async file => open([input('calibrated.npz', await file.arrayBuffer())])

test('noisy calibration removes column shading on an independent scan while retaining a dark line', async () => {
  const { engine: e } = await demo()
  await e.open({ id: 2 })
  const a = await inspectFlat(e, { spec, box })
  const p = a.profile
  assert.deepEqual(
    [p.bad, p.target, p.file.saturation, p.flags[5], p.flags[8], p.flags[901]],
    [3, 137, 255, 3, 2, 4],
  )
  near(a.before, 14.258211652229793)
  near(a.after, 0.38175870395304873)
  assert.equal(a.valid, 1021 * 256)
  assert.equal((await flatCSV(p).text()).trim().split(/\r?\n/).length, 1025)
  const ds = await e.open({ id: 0 })
  const file = readFlat(JSON.stringify(p.file), ds)
  const b = await inspectFlat(e, { file, box })
  assert.ok(b.data[128 * 1024 + 535] < 40 && b.data[128 * 1024 + 525] > 100)
  assert.ok(Number.isNaN(b.data[901]))
  assert.deepEqual(b.profile.gain, p.gain)
  assert.ok(file && !JSON.stringify(file).includes('.pgm'))
})

test('NPZ carries a traceable raw image, flags and actual gains through a second crop', async () => {
  const { engine: e, ds } = await demo()
  const { profile } = await inspectFlat(e, { spec, box })
  const b = { left: 4, right: 60, top: 80, bottom: 155 }
  const original = await readWindow(e, b, 'image', ds.defaults, { limit: 8000 })
  const result = await crop(e, b, profile.file)
  const members = unzipSync(new Uint8Array(await result.arrayBuffer()))
  for (const k of ['image', 'image_flags', 'image_raw', 'image_raw_flags', 'flat_bias', 'flat_gain'])
    assert.ok(members[k + '.npy'])
  const { engine: z, ds: dd } = await again(result)
  assert.equal(dd.cut.flat.target, 137)
  assert.equal(dd.defaults.image.type, 'NPZ · 平场灰度')
  assert.equal(dd.canReinterpret, false)
  assert.throws(() => flatProfile(dd, profile.file), /未校正/)
  const p = await z.probe({ line: 0, col: 6 }, dd.defaults)
  assert.equal(p.rawImage, original.data[6])
  near(p.image[0], (p.rawImage - profile.bias[10]) * profile.gain[10])
  assert.ok(Number.isNaN((await z.probe({ line: 0, col: 1 }, dd.defaults)).image[0]))
  const cc = await again(await crop(z, { left: 1, right: 20, top: 1, bottom: 50 }))
  const q = await cc.engine.probe({ line: 1, col: 5 }, cc.ds.defaults)
  assert.equal(q.rawImage, original.data[2 * 56 + 6])
  near(q.image[0], (q.rawImage - profile.bias[10]) * profile.gain[10])
  assert.equal(cc.ds.cut.box.left, 5)
  for (const key of ['image', 'image_flags', 'image_raw', 'image_raw_flags', 'flat_gain', 'flat_bias']) {
    const a = members[key + '.npy']
    a[a.length - 1] ^= 1
    await assert.rejects(() => again(new Blob([zipSync(members)])), /不一致|无效/)
    a[a.length - 1] ^= 1
  }
  assert.deepEqual((await readWindow(e, b, 'image', ds.defaults, { limit: 8000 })).data, original.data)
})

test('one scan may use disjoint dark/light bands, missing and saturated rows do not count as references', async () => {
  const v = pgm(16, 30, (x, y) =>
    y < 10
      ? 10
      : y < 20
        ? (x === 3 && y <= 12) || (x === 4 && y <= 11)
          ? 255
          : 110
        : y === 28
          ? 255
          : 60,
  )
  const { engine: e } = await open([input('rows.pgm', v)])
  const q = { ...spec, dark: { id: 0, start: 0, end: 10 }, light: { id: 0, start: 10, end: 20 } }
  const b = { left: 0, right: 16, top: 20, bottom: 30 }
  const r = await inspectFlat(e, { spec: q, box: b })
  assert.deepEqual(
    [r.profile.bad, r.profile.flags[3], r.profile.flags[4], r.valid, r.saturated, r.before, r.after],
    [1, 2, 0, 135, 16, 0, 0],
  )
  assert.equal(r.data[0], 50)
  await assert.rejects(
    () => inspectFlat(e, { spec: { ...q, dark: { id: 0, start: 0, end: 12 } }, box: b }),
    /重叠/,
  )
  await assert.rejects(
    () => inspectFlat(e, { spec: { ...q, dark: { id: 0, start: 0, end: 7 } }, box: b }),
    /至少/,
  )
  await assert.rejects(
    () => inspectFlat(e, { spec: { ...q, light: q.dark, dark: q.light }, box: b }),
    /没有可用/,
  )
})
test('reloaded references refuse incompatible dimensions, non-finite numbers and malformed statistics', async () => {
  const { engine, ds } = await demo()
  const r = await inspectFlat(engine, { spec, box })
  for (const alter of [
    f => (f.minimum = 0),
    f => (f.input.cols = 1023),
    f => (f.sensorMax = 254),
    f => f.origin++,
    f => f.light.valid.pop(),
    f => (f.light.median[0] = NaN),
    f => (f.dark.clipped[0] = 800),
    f => (f.light.rows = 5),
    f => (f.schema += '-x'),
  ]) {
    const file = structuredClone(r.profile.file)
    alter(file)
    assert.throws(() => flatProfile(ds, file))
  }
  assert.throws(() => readFlat('not json', ds), /解析/)
})

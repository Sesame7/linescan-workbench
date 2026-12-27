import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, zipSync } from 'fflate'
import { input, open, pgm } from './helpers.mjs'
import { planeFrames, standardJob, surface, center } from '../scripts/laser-standards.mjs'
import { fitLaser } from '../app/laser-standard.ts'
import { axisMap, makeAxis, maxStations, checkedAxis } from '../app/laser-axis.ts'
import { defaultLaser, traceLaser, checkedLaser } from '../app/laser.ts'
import { laserCSV, laserNPZ, laserSectionCSV } from '../app/laser-output.ts'
import { makePlan, readPlan, planText } from '../app/plan.ts'
import { recipeText, unpack } from '../app/suite.ts'
import { extract } from '../app/extract.ts'
import { npy, asNpy } from '../app/numeric.ts'
import { original, cutName } from '../app/cut.ts'
import { csvRows } from './process-browser.mjs'
const fixture = async vertical => {
  const data = await open(Object.entries(planeFrames(vertical)).map(([name, v]) => input(name, v)))
  const job = standardJob(data.ds, vertical)
  const result = await fitLaser(data.engine, job)
  const spec = { ...job.spec, calibration: result.calibration }
  return { ...data, ...result, spec, job }
}
const load = blob => open([input('part.npz', blob)])
const near = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b)
test('two known heights remove position-dependent bias in both sensor orientations, independent third plane measures error', async () => {
  for (const vertical of [true, false]) {
    const { ds, engine, settings, spec, calibration: c, job, csv } = await fixture(vertical)
    assert.equal(c.valid, 315)
    assert.equal(c.axis.sign, -1)
    assert.equal(c.verification.valid, 315)
    assert.ok(c.verification.rms < 0.0008 && c.verification.max < 0.0018)
    const { calibration: without } = await fitLaser(engine, { ...job, verify: undefined })
    assert.deepEqual(without.axis, c.axis)
    const rows = csvRows(await csv.text())
    assert.equal(rows.length, 320)
    assert.equal(rows[21].status, '低位无亮线')
    assert.equal(rows[40].status, '高位饱和')
    assert.equal(rows[288].status, '低位多条亮线')
    assert.equal(rows[208].high_valid, '4')
    assert.equal(rows[208].high_frames, '5')
    const map = axisMap(c.axis)
    near(+rows[208].zero_px, center(208, 0), 0.04)
    const r = await traceLaser(engine, { spec, settings })
    assert.deepEqual([r.total, r.valid, r.review, r.worst], [20480, 20090, 1, 42])
    assert.equal(r.flags[320 * 42 + 160], 8)
    assert.equal(r.flags[40], 7)
    assert.equal(r.flags[320 * 8 + 262], 9)
    const results = csvRows(await laserCSV(ds, r).text())
    assert.equal(results[8].outside, '10')
    assert.equal(results[42].peak_at_white, '40')
    assert.equal(results[42].depth_mm_per_px, '')
    assert.equal(results[42].zero_px, '')
    for (let i = 0; i < r.total; i++) {
      if (r.flags[i]) {
        assert.ok(Number.isNaN(r.positions[i]))
        continue
      }
      const x = i % 320,
        y = Math.floor(i / 320),
        z = map.height(x, r.positions[i])
      near(z, surface(x, y), 0.003)
      near(map.position(x, z), r.positions[i])
    }
    const ext = await traceLaser(engine, { spec: { ...spec, extend: true, frame: 1009 }, settings })
    assert.equal(ext.review, 1)
    const section = csvRows(await laserSectionCSV(ds, ext, 0).text())
    assert.equal(section[262].status, '外推')
    assert.equal(+section[262][vertical ? 'camera_row' : 'camera_column'], 262)
    near(+section[262].z_mm, 5.35, 0.003)
    assert.equal(section[40].z_mm, '')
    const re = await load(await laserNPZ(ds, ext))
    near((await re.engine.layer(1, 'height')).data[262], 5.35, 0.003)
  }
})
test('metric cut preserves exact camera coordinates after successive recrops, including an uncalibrated strip', async () => {
  const { engine, ds, spec, settings } = await fixture(false)
  const r = await traceLaser(engine, { spec, settings })
  const data = await laserNPZ(ds, r)
  const files = unzipSync(new Uint8Array(await data.arrayBuffer()))
  const pairs = npy(files['laser_planes.npy'].slice().buffer)
  assert.deepEqual([pairs.height, pairs.width], [320, 2])
  assert.deepEqual(pairs.data, axisMap(spec.calibration.axis).pixels)
  let ctx = await load(data)
  assert.deepEqual(ctx.ds.cut.scale, { column: 0.2, pitch: 0.6, z: 1 })
  assert.equal(ctx.ds.defaults.height.type, 'NPZ · 标定高度')
  const crop = (ctx, box, scale = {}) =>
    extract(ctx.engine, { box, settings: ctx.settings, scale }).then(load)
  await assert.rejects(crop(ctx, { left: 0, top: 0, right: 40, bottom: 30 }, { z: 2 }), /重复缩放/)
  for (const b of [
    { left: 10, top: 2, right: 300, bottom: 60 },
    { left: 8, top: 4, right: 204, bottom: 52 },
  ]) {
    ctx = await crop(ctx, b)
    const { cut, cols } = ctx.ds
    const map = axisMap(cut.laser.axis)
    assert.equal(cut.scale.z, 1)
    const plane = await ctx.engine.layer(1, 'height')
    for (let k = 0; k < plane.data.length; k++) {
      const i = k % cols,
        x = cut.box.left + i,
        frame = original(cut, Math.floor(k / cols), true).frame
      const expected = r.positions[(frame - ds.first) * 320 + x]
      if (Number.isFinite(expected)) near(map.position(i, plane.data[k]), expected)
      else assert.equal(plane.mask[k], 0)
    }
  }
  const dark = await crop(ctx, { left: 3, top: 0, right: 6, bottom: 10 })
  assert.equal(axisMap(dark.ds.cut.laser.axis).valid, 0)
  assert.ok((await dark.engine.layer(1, 'height')).data.every(Number.isNaN))
  const header = JSON.parse(new TextDecoder().decode(npy(files[cutName].slice().buffer).data))
  header.scale.z = 0.1
  files[cutName] = new Uint8Array(
    await asNpy(new TextEncoder().encode(JSON.stringify(header))).arrayBuffer(),
  )
  await assert.rejects(load(zipSync(files)))
})
test('plan rejects stale extraction, malformed coefficients, tampered metadata, wrong sensor or overlapping reference samples', async () => {
  const { engine, ds, spec, settings, job, calibration: c } = await fixture(false)
  const plan = makePlan(ds, settings, {}, { kind: 'laser', spec })
  assert.equal(plan.schema, 'linescan-workbench/plan-4')
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  assert.throws(() => readPlan(JSON.stringify({ ...plan, schema: 'linescan-workbench/plan-3' }), ds))
  for (const update of [
    { depth: 1 },
    { zero: 1 },
    { level: 19 },
    { vertical: true },
    { minWidth: 2 },
    { roi: { ...spec.roi, left: 1 } },
    { extend: false },
  ]) {
    assert.throws(() => checkedLaser(ds, { ...spec, ...update }))
  }
  for (const update of [
    { axis: { ...c.axis, sign: 1 } },
    { axis: { ...c.axis, values: '===' } },
    { valid: 100 },
    { rows: 240 },
    { white: 4095 },
    { verification: { ...c.verification, max: 0 } },
  ]) {
    assert.throws(() => checkedLaser(ds, { ...spec, calibration: { ...c, ...update } }))
  }
  for (const update of [
    { verify: { ...job.verify, id: 2 } },
    { high: { ...job.high, z: -5 } },
    { saturation: 256 },
    { verify: { ...job.verify, z: 5 } },
    { spec: { ...job.spec, minValid: 100 } },
  ]) {
    await assert.rejects(fitLaser(engine, { ...job, ...update }))
  }
})

test('one sequence can supply disjoint individual frames, positive gain and negative Z; short or inconsistent displacements are invalid', async () => {
  const { engine, ds, settings } = await open(
    [0, 1, 2].map(i =>
      input(
        'g_' + (100 + i) + '.pgm',
        pgm(14, 32, (x, y) => (y === 10 + (x === 3 ? -1 : x === 4 ? 0.5 : 6) * i ? 160 : 0)),
      ),
    ),
  )
  const ref = (frame, z) => ({ id: 0, frame, z })
  const spec = { ...defaultLaser(ds), level: 5, frame: 101 }
  const job = {
    settings,
    spec,
    low: ref(100, -1),
    high: ref(102, 3),
    verify: ref(101, 1),
    saturation: 255,
  }
  const { calibration: c } = await fitLaser(engine, job)
  assert.equal(c.valid, 12)
  assert.equal(c.axis.sign, 1)
  assert.equal(c.verification.rms, 0)
  assert.equal(axisMap(c.axis).position(0, 0), 13)
  await assert.rejects(fitLaser(engine, { ...job, low: ref(null, -1) }), /重复/)
  await assert.rejects(fitLaser(engine, { ...job, high: ref(101, 3), verify: ref(101, 1) }), /重复/)
})
test('long camera plan keeps binary precision within the bounded loader and cannot be downgraded', async () => {
  const n = maxStations
  const { ds, settings } = await open([
    input(
      'g.pgm',
      pgm(n, 12, () => 75),
    ),
  ])
  const spec = defaultLaser(ds)
  const pixels = Float64Array.from({ length: n * 2 }, (_, i) => (i % 2 ? 7 : 3) + Math.sin(i) / 3)
  const axis = makeAxis(-5, 3, 1, pixels)
  const calibration = {
    ...spec,
    format: 'laser-planes-1',
    valid: n,
    axis,
    rows: 12,
    cols: n,
    white: 255,
    saturation: 255,
  }
  const plan = makePlan(ds, settings, {}, { kind: 'laser', spec: { ...spec, calibration } })
  const file = new File([JSON.stringify(plan)], 'long.json')
  assert.ok(file.size > 65536 && file.size <= 512 * 1024)
  assert.equal(await recipeText(file), await planText(file))
  assert.deepEqual(
    axisMap(unpack(await planText(file), ds).tasks[0].plan.action.spec.calibration.axis).pixels,
    pixels,
  )
  assert.throws(() => checkedAxis(makeAxis(0, 3, 1, new Float64Array([3, NaN])), 1))
  assert.throws(() => checkedAxis(makeAxis(0, 3, 1, new Float64Array([2, 3.9])), 1))
})

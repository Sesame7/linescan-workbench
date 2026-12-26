import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { pgm, input, open } from './helpers.mjs'
import { csvRows } from './process-browser.mjs'
import { checkedLaser, defaultLaser, traceLaser } from '../app/laser.ts'
import { laserCSV, laserNPZ, laserSectionCSV } from '../app/laser-output.ts'
import { npy } from '../app/numeric.ts'
import { original } from '../app/cut.ts'
import { extract } from '../app/extract.ts'

const cam = (i, vertical = false, fn = () => undefined) =>
  input(
    'cam_' + i + '.pgm',
    pgm(vertical ? 40 : 90, vertical ? 90 : 40, (x, y) => {
      const a = vertical ? y : x,
        t = vertical ? x : y
      const c = 3 + i + Math.floor(a / 10)
      return fn(a, t, c) ?? (t === c ? 160 : t === c + 1 ? 60 : 10)
    }),
  )
const roi = { left: 10, top: 4, right: 80, bottom: 32 }
async function rays(files, options = {}) {
  const ctx = await open(files)
  const spec = { ...defaultLaser(ctx.ds), roi, level: 10, ...options }
  const job = { settings: ctx.settings, spec }
  const result = await traceLaser(ctx.engine, job)
  return { ...ctx, job, spec, result }
}
test('subpixel extraction, tilt, coordinates and signed depth obey camera orientation, crop and frame order', async () => {
  for (const vertical of [false, true]) {
    const { ds, result: r } = await rays([cam(7, vertical), cam(8, vertical)], {
      vertical,
      roi: vertical ? { left: 4, top: 10, right: 32, bottom: 80 } : roi,
      zero: 18,
      depth: -0.12,
      travel: 1,
      transverse: 0.1,
    })
    assert.deepEqual([r.valid, r.total, r.review], [140, 140, 0])
    assert.equal(r.positions[0], 11.25)
    assert.equal(r.positions[139], 18.25)
    assert.equal(r.frames[0].width, 2)
    assert.equal(r.frames[0].center, 14.25)
    assert.ok(Math.abs(r.frames[0].angle - 5.596) < 0.004)
    const rows = csvRows(await laserSectionCSV(ds, r, 0).text())
    assert.equal(+rows[0].camera_frame, 7)
    assert.equal(+rows[0].camera_column, vertical ? 11.25 : 10)
    assert.equal(+rows[0].camera_row, vertical ? 10 : 11.25)
    assert.ok(Math.abs(+rows[0].z_mm - 0.81) < 1e-12)
    assert.equal(+rows[10].distance_from_roi_start_mm, 1)
    assert.equal(+csvRows(await laserCSV(ds, r).text())[1].valid, 70)
  }
})
test('reject edge, split, dim, too-wide lobes and flag clipping at white, preserving usable samples', async () => {
  const { result: r } = await rays(
    [
      cam(4, false, (x, y, c) => {
        if (x === 10) return y === 4 ? 50 : 10
        if (x === 11 && y === 26) return 145
        if (x === 12) return 10
        if (x === 13) return y >= 5 && y <= 19 ? 100 : 10
        if (x >= 14 && x <= 35 && y === c) return 255
      }),
    ],
    { maxWidth: 6 },
  )
  assert.deepEqual(Array.from(r.flags.slice(0, 5)), [4, 3, 2, 5, 0])
  assert.ok(r.positions.slice(0, 4).every(Number.isNaN))
  assert.equal(r.saturated, 22)
  assert.equal(r.review, 1)
  const off = await rays([cam(4, false, () => 0)], { level: null })
  assert.equal(off.result.valid, 0)
  assert.equal(off.result.review, 1)
})
test('camera gaps occupy distinct NaN profiles; derived NPZ and a second crop retain calibration, raw displacement, reasons and frame mapping', async () => {
  const { ds, result: r } = await rays([cam(4), cam(6)], {
    zero: 18,
    depth: -0.12,
    travel: 0.25,
    transverse: 0.1,
  })
  assert.equal(r.total, 210)
  assert.equal(r.valid, 140)
  assert.equal(r.review, 1)
  assert.equal(r.worst, 1)
  assert.equal(r.flags[70], 1)
  const npz = await laserNPZ(ds, r)
  const files = unzipSync(new Uint8Array(await npz.arrayBuffer()))
  assert.equal(npy(files['laser_width.npy'].slice().buffer).data[5], 2)
  assert.equal(npy(files['laser_reason.npy'].slice().buffer).data[70], 1)
  const saved = await open([input('stripe.npz', npz)])
  assert.deepEqual(saved.ds.cut.scale, { column: 0.1, pitch: 0.25, z: 0.12 })
  assert.equal(saved.ds.cut.laser.sign, -1)
  assert.equal(saved.ds.cols, 70)
  assert.equal(saved.ds.rows, 3)
  const z = await saved.engine.layer(1, 'height')
  assert.equal(z.data[0], 9.75)
  assert.equal(z.data[149], 7.75)
  assert.equal(z.mask[70], 0)
  const part = await extract(saved.engine, {
    settings: saved.settings,
    box: { left: 12, top: 1, right: 63, bottom: 3 },
    scale: saved.ds.cut.scale,
  })
  const re = await open([input('part.npz', part)])
  assert.equal(original(re.ds.cut, 1, true).frame, 6)
  assert.equal(re.ds.cut.box.left, 22)
  assert.equal(re.ds.cut.laser.zero, 18)
  assert.equal((await re.engine.layer(1, 'height')).data[51], 6.75)
  assert.throws(() => checkedLaser(re.ds, defaultLaser(re.ds)))
})
test('automatic threshold, per-frame range, geometry validation and finite calibration', async () => {
  const { ds, result: r, spec } = await rays([cam(2), cam(3)], { frame: 3, level: null })
  assert.equal(r.valid, 70)
  assert.equal(r.frames[0].level, 25)
  assert.equal(r.frames[0].frame, 3)
  for (const wrong of [
    { minWidth: 0 },
    { maxWidth: 65536 },
    { level: NaN },
    { zero: Infinity },
    { depth: 0 },
    { travel: -2 },
    { frame: 9 },
    { vertical: 1 },
    { roi: { ...roi, bottom: 41 } },
  ])
    assert.throws(() => checkedLaser(ds, { ...spec, ...wrong }))
})

test('known signal and fault injections match individual centres and both batch artifacts, including the shared byte budget', async () => {
  const { laserSample, idealCenter, scanPlan } = await import('../scripts/laser.mjs')
  const { makePlan, readPlan } = await import('../app/plan.ts')
  const { targetsFor, suiteOf, execute } = await import('../app/suite.ts')
  const { runGroup } = await import('../app/batch.ts')
  const { historyText, summaryCSV, archive } = await import('../app/batch-output.ts')
  const { engine, ds, index, settings } = await open(
    Object.entries(laserSample()).map(([k, v]) => input(k, v)),
  )
  const spec = scanPlan(ds)
  const r = await traceLaser(engine, { spec, settings })
  assert.equal(r.valid, 384 * 96)
  let maxError = 0
  for (let i = 0; i < r.total; i++)
    maxError = Math.max(maxError, Math.abs(r.positions[i] - idealCenter(i % 384, Math.floor(i / 384))))
  assert.ok(maxError < 0.035)
  const plan = makePlan(ds, settings, {}, { kind: 'laser', spec })
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  const suite = suiteOf('laser', [{ name: 'laser', plan }])
  const targets = targetsFor(ds, index, { id: 0 }, 'all', new Set())
  const perform = budget =>
    execute(
      suite,
      targets,
      job => runGroup(engine, job),
      () => {},
      budget,
    )
  const run = await perform(2500000)
  const [one, two] = run.groups.map(g => g.items[0])
  assert.equal(one.status, 'ok')
  assert.equal(two.status, 'review')
  assert.equal(two.valid, 35885)
  assert.equal(two.frame, 1041)
  assert.match(two.note, /9 帧需复核/)
  assert.equal(csvRows(await two.csv.text()).filter(f => f.status === 'review').length, 9)
  assert.equal(JSON.parse(historyText(run)).groups[0].items[0].npz, undefined)
  const files = unzipSync(new Uint8Array(await (await archive(run)).arrayBuffer()))
  const summary = csvRows(await summaryCSV(run).text())
  const data = files[summary[1].profile_npz]
  const opened = await open([input('laser.npz', data)])
  assert.equal(opened.ds.cut.first, 1001)
  const out = await opened.engine.layer(1, 'height')
  assert.equal(out.absent[40 * 384], 1)
  assert.ok(Math.abs(out.data[26 * 384 + 66] * 0.05 - 1.45) < 0.003)
  const partial = await perform(one.csv.size + one.npz.size)
  assert.ok(partial.groups[0].items[0].npz)
  assert.equal(partial.groups[1].items[0].npz, undefined)
  assert.ok(partial.groups[1].items[0].detailSkipped)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { learnFeature, locateFeatures } from '../app/feature.ts'
import { describePatch, findMatches, columnSupport } from '../app/matcher.ts'
import { featureCSV } from '../app/feature-output.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { runGroup } from '../app/batch.ts'
import { suiteOf, unpack, toJSON } from '../app/suite.ts'
import { input, pgm, open } from './helpers.mjs'
import { csvRows } from './process-browser.mjs'

const calibration = { column: 0.1, pitch: 0.1, z: 0.1 }
async function strip() {
  const e = new Engine()
  await e.index([], false, false, false, true)
  const ds = await e.open({ id: 0 }),
    channel = 'image',
    box = { left: 170, right: 211, top: 87, bottom: 128 }
  const model = await learnFeature(e, { channel, box, settings: ds.defaults })
  const spec = {
    channel,
    box,
    model,
    local: true,
    radius: 24,
    similarity: 80,
    expected: null,
    shift: 7,
    height: { low: -2.1, high: -1.5 },
  }
  return { e, ds, spec, job: { settings: ds.defaults, spec, scale: calibration } }
}
test('find true integer shifts across four scans and measure the unaltered centre height', async () => {
  const { e, spec, job } = await strip()
  for (const [id, dx, dy, verdict] of [
    [0, 0, 0, 'ok'],
    [1, 4, 7, 'over'],
    [2, -3, -5, 'ok'],
    [3, 3, 0, 'ok'],
  ]) {
    job.settings = (await e.open({ id })).defaults
    const r = await locateFeatures(e, job)
    assert.equal(r.status, verdict)
    const p = r.items[0]
    assert.deepEqual([p.dx, p.dy, p.col, p.line], [dx, dy, 190 + dx, 107 + dy])
    assert.equal(p.distance, Math.hypot(dx, dy))
    assert.equal(p.height, -1.8)
    if (id === 0) assert.equal(p.score, 1)
    if (id === 1) assert.match(p.issue, /偏移/)
  }
  spec.height.low = -1.7
  assert.equal((await locateFeatures(e, job)).title, '高度超限')
  job.settings = { ...job.settings, ceiling: 1 }
  const missing = await locateFeatures(e, job)
  assert.equal(missing.title, '高度缺测')
  assert.equal(missing.items[0].height, undefined)
  assert.equal(missing.status, 'review')
})
test('full area count, evidence rows, source frame lag and calibrated height', async () => {
  const { e, ds, spec, job } = await strip()
  Object.assign(spec, { local: false, box: { left: 0, right: 288, top: 0, bottom: 768 }, expected: 3 })
  const result = await locateFeatures(e, job)
  assert.equal(result.status, 'ok')
  assert.equal(result.items.length, 3)
  const csv = csvRows(await featureCSV(ds, job, result).text())
  assert.deepEqual(
    csv.map(x => +x.scan_line),
    [107, 674, 287],
  )
  assert.ok(csv.every(x => x.height_unit === 'mm' && +x.center_minus_rim === -1.8))
  assert.deepEqual(
    csv.map(x => x.from_previous_lines),
    ['', '387', '180'],
  )
  assert.deepEqual(
    csv.map(x => x.from_previous_mm),
    ['', '38.7', '18'],
  )
  job.settings = { ...job.settings, offset: 25 }
  const rows = csvRows(await featureCSV(ds, job, await locateFeatures(e, job)).text())
  assert.equal(+rows[0].source_row, 107)
  assert.equal(+rows[0].height_row, 4)
  assert.equal(+rows[0].height_frame, +rows[0].source_frame + 1)
  delete spec.height
  job.scale = {}
  const uncalibrated = csvRows(await featureCSV(ds, job, await locateFeatures(e, job)).text())
  assert.ok(uncalibrated.every(x => x.from_previous_mm === '' && x.pitch_mm_per_line === ''))
  spec.expected = 2
  assert.equal((await locateFeatures(e, job)).title, '数量偏多')
  spec.expected = 4
  assert.equal((await locateFeatures(e, job)).title, '数量不足')
  spec.expected = null
  assert.equal((await locateFeatures(e, job)).status, 'info')
})
test('template plans validate calibration, descriptor, direction, nominal window and collection', async () => {
  const { e, ds, spec } = await strip()
  const plan = makePlan(ds, ds.defaults, calibration, { kind: 'feature', spec })
  const saved = toJSON(plan)
  assert.ok(!plan.allLines && saved.length < 7000)
  assert.deepEqual(readPlan(saved, ds), plan)
  for (const inject of [
    { local: 1 },
    { similarity: 101 },
    { radius: 513 },
    { radius: 2, shift: 3 },
    { reverse: 1 },
    { spread: 'yes' },
    { height: { low: 2, high: 1 } },
    { box: { ...spec.box, right: 200 } },
    { model: { ...spec.model, height: 1 } },
    { model: { ...spec.model, values: [1] } },
    { model: { ...spec.model, values: Array(144).fill(0) } },
    { model: { ...spec.model, values: Array(144).fill(null) } },
    { local: false, expected: 501 },
  ]) {
    const broken = JSON.parse(saved)
    Object.assign(broken.action.spec, inject)
    assert.throws(() => readPlan(toJSON(broken), ds))
  }
  assert.throws(() => readPlan(toJSON({ ...plan, allLines: true }), ds))
  const suite = unpack(toJSON(suiteOf('检测', [{ name: '孔', plan }])), ds)
  const result = await runGroup(e, { suite, target: { name: '移动件', args: { id: 1 } }, bytes: 1e6 })
  const [row] = result.items
  assert.equal(row.status, 'over')
  assert.deepEqual([row.line, row.col], [114, 194])
  assert.equal(row.unit, '%')
  assert.match(await row.csv.text(), /偏移超限/)
})
const random = (x, y) => ((17 * x + 23 * y + x * y * 11 + 9 * x * x) % 223) + 20
function patch(w, h, fn) {
  const data = Float64Array.from({ length: w * h }, (_, k) => fn(k % w, Math.floor(k / w)))
  return { width: w, height: h, data, valid: data.filter(Number.isFinite).length }
}
const tick = async () => {}
test('uneven block sizes, scan reversal, gain and bias retain a 100% self match', async () => {
  for (const [w, h] of [
    [13, 19],
    [29, 27],
    [63, 79],
    [8, 8],
  ]) {
    const t = describePatch(patch(w, h, random))
    const q = patch(w, h, (x, y) => random(x, h - 1 - y) * 2 + 37)
    const hit = await findMatches(q, t, 1, true, tick, undefined, true)
    assert.equal(hit.found[0].score, 1)
    assert.equal((await findMatches(q, t, 1, true, tick)).found.length, 0)
  }
})
test('interleaved columns are tested without interpolation and cannot hide contiguous voids', async () => {
  const sparse = patch(72, 72, (x, y) => (x % 2 ? random(x, y) : NaN))
  assert.throws(() => describePatch(sparse), /分区/)
  const t = describePatch(sparse, true)
  const hit = await findMatches(sparse, t, 1, true, tick, columnSupport(sparse))
  assert.equal(hit.found[0].score, 1)
  const hole = patch(72, 72, (x, y) => (x % 2 && (x < 22 || x >= 50) ? random(x, y) : NaN))
  assert.throws(() => describePatch(hole, true), /分区/)
  const lost = await findMatches(hole, t, 0.1, true, tick, columnSupport(hole))
  assert.equal(lost.supported, 0)
  assert.equal(lost.best, undefined)
})
test('two independent identical candidates are ambiguous locally, flat images need review', async () => {
  const channel = 'image',
    box = { left: 10, right: 34, top: 5, bottom: 29 }
  const load = fn => open([input('camera.pgm', pgm(80, 40, fn))])
  const { engine, settings } = await load((x, y) =>
    x >= 10 && x < 74 && y >= 5 && y < 29 && (x - 10) % 40 < 24 ? random((x - 10) % 40, y - 5) : 55,
  )
  const model = await learnFeature(engine, { channel, box, settings })
  const spec = {
    box,
    model,
    channel,
    radius: 42,
    similarity: 100,
    expected: null,
    shift: null,
    local: true,
  }
  const job = { spec, settings, scale: {} }
  const r = await locateFeatures(engine, job)
  assert.equal(r.title, '位置不唯一')
  assert.equal(r.status, 'review')
  assert.equal(r.alternate, 1)
  Object.assign(spec, { local: false, box: { left: 0, top: 0, right: 80, bottom: 40 }, expected: 2 })
  assert.equal((await locateFeatures(engine, job)).items.length, 2)
  const plain = await load(() => 55)
  const none = await locateFeatures(plain.engine, { ...job, settings: plain.settings })
  assert.equal(none.title, '缺少可辨纹理')
  assert.equal(none.status, 'review')
  assert.equal(none.items.length, 0)
  assert.match(await featureCSV(plain.ds, job, none).text(), /缺少可辨纹理/)
  await assert.rejects(learnFeature(plain.engine, { box, channel, settings: plain.settings }), /对比度/)
})
test('bound the result set even for an overly permissive periodic search', async () => {
  const repeat = (x, y) => random(x % 8, y % 8)
  const t = describePatch(patch(8, 8, repeat))
  const r = await findMatches(patch(192, 192, repeat), t, 0.999, false, tick)
  assert.ok(r.truncated)
  assert.equal(r.found.length, 500)
})

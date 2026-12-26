import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { mono } from '../app/model.ts'
import { readWindow, median } from '../app/window.ts'
import { inspectSurface, surfaceStatus, defaultSurface } from '../app/surface.ts'
import { stripSurface } from '../app/strip.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { surfaceCSV, blocksCSV } from '../app/surface-output.ts'
import { cell } from '../app/csv.ts'
import { peerPosition } from '../app/compare.ts'

function sample(w, h, fn, x) {
  const r = mono(
    Float64Array.from({ length: w * h }, (_, i) => fn(i % w, Math.floor(i / w))),
    w,
    h,
    'height',
  )
  r.axis = x
  const settings = {
    height: { type: 'Float64Array', rgb: false },
    offset: 0,
    missing: null,
    floor: null,
    ceiling: null,
  }
  const active = {
    kind: 'height',
    paired: false,
    axis: !!x,
    defaults: settings,
    id: 0,
    first: 7,
    last: 7,
    cols: w,
    rows: h,
  }
  const engine = { active, layer: async (frame, ch) => (frame === 7 && ch === 'height' ? r : undefined) }
  const spec = {
    ...defaultSurface(),
    channel: 'height',
    box: { top: 0, bottom: h, left: 0, right: w },
    minimum: 1,
    minValid: 100,
  }
  const run = (q = {}, scale = {}) =>
    inspectSurface(engine, { spec: { ...spec, ...q }, settings, scale })
  return { engine, spec, settings, run }
}
const scale = { column: 0.1, pitch: 0.1, z: 0.1 }
const near = (x, y, t = 1e-8) => assert.ok(Math.abs(x - y) < t, x + ' vs ' + y)

test('partial medians agree with a sorted oracle on constants, ramps and duplicate-heavy sequences', () => {
  assert.ok(Number.isNaN(median(new Float64Array())))
  for (let n = 1; n < 400; n++) {
    for (const fn of [i => i, i => -i, () => 5, i => Math.floor(Math.sin(i * 8389.1 + n) * 12)]) {
      const a = Float64Array.from({ length: n + 5 }, (_, i) => (i >= n ? -1e8 : fn(i)))
      const b = a.slice(0, n).sort()
      assert.equal(median(a, n), (b[(n - 1) >> 1] + b[n >> 1]) / 2)
    }
  }
})
test('profile and row medians keep signs, reject specks, never bridge missing data', async () => {
  const { run } = sample(
    6,
    9,
    (x, y) =>
      x * 2 +
      (x === 1 && (y === 2 || y === 4)
        ? 5
        : x === 2 && y === 3
          ? -3
          : x === 2 && y === 5
            ? 5
            : x === 1 && y === 3
              ? NaN
              : 0),
  )
  const q = await run()
  assert.equal(q.valid, 53)
  assert.equal(q.threshold, 0)
  assert.equal(q.count, 3)
  assert.equal(q.flagged, 4)
  assert.deepEqual(q.firstMissing, { line: 3, col: 1 })
  assert.deepEqual(
    q.spots.map(p => [p.count, p.peak]),
    [
      [2, 5],
      [1, 5],
      [1, -3],
    ],
  )
  assert.equal(surfaceStatus(q).title, '测量不完整')
  const v = await run({ sign: 'positive', tolerance: 4, minimum: 2 })
  assert.equal(v.small, 1)
  assert.equal(v.count, 1)
  assert.equal(v.mask.filter(Boolean).length, 2)
  assert.equal(surfaceStatus(v).title, '超限')
  assert.ok(surfaceStatus(v).incomplete)
  const row = await sample(6, 9, (x, y) => y * 3 + (x === 2 ? -3 : 0)).run({
    baseline: 'row',
    sign: 'negative',
  })
  assert.equal(row.count, 1)
  assert.equal(row.spots[0].count, 9)
  assert.equal(surfaceStatus(row).title, '有候选')
  await assert.rejects(() => sample(8, 2, () => 1).run(), /三行/)
  const empty = await sample(6, 10, () => NaN).run({ minValid: 0, tolerance: 0 })
  assert.equal(surfaceStatus(empty).title, '测量不完整')
  assert.equal(empty.valid, 0)
})
test('axial trend rejects off-plane points on a decreasing non-uniform, shifted X axis', async () => {
  const axis = Float64Array.from({ length: 32 }, (_, i) => 1e7 - i * i * 0.25)
  const { run } = sample(
    32,
    64,
    (x, y) => 2e5 + 0.5 * (axis[x] - 1e7) - 0.75 * y + (x < 4 && y >= 28 && y < 31 ? 4 : 0),
    axis,
  )
  const s = await run({ baseline: 'plane', tolerance: 0.05 }, scale)
  assert.equal(s.count, 1)
  assert.equal(s.spots[0].count, 12)
  assert.equal(s.pixelArea, undefined)
  near(s.spots[0].peak, 0.4)
  near(s.min, 0)
  near(s.rms, 0.4 * Math.sqrt(12 / 2048))
  await assert.rejects(
    () => sample(5, 7, () => 1, new Float64Array(5)).run({ baseline: 'plane' }),
    /不足/,
  )
  const { run: fixed } = sample(5, 7, x => x + 78)
  const r = await fixed({ baseline: 'fixed', level: 8, tolerance: 0.1 }, scale)
  assert.deepEqual(
    r.spots.map(p => p.count),
    [7, 7],
  )
  near(r.max, 0.2)
  near(r.min, -0.2)
  near(r.pixelArea, 0.01)
})
test('read full-resolution boxes through negative frame lag, a missing frame and a height filter', async () => {
  const { engine, settings } = sample(5, 4, (x, y) => x + y * 5)
  const read = engine.layer
  engine.active.last = 9
  engine.layer = (f, ch) => read(f === 9 ? 7 : f, ch)
  const box = { left: 1, right: 4, top: 0, bottom: 12 }
  const a = await readWindow(
    engine,
    box,
    'height',
    { ...settings, offset: -1, missing: 2, ceiling: 15 },
    { limit: 36 },
  )
  assert.equal(a.missingLines, 5)
  assert.equal(a.valid, 16)
  assert.deepEqual([...a.data.slice(0, 6)], [NaN, NaN, NaN, 1, NaN, 3])
  await assert.rejects(() => readWindow(engine, box, 'height', settings, { limit: 35 }), /缩小/)
})
test('strip profile distinguishes known spots from missing samples, plan roundtrips and CSV retains source rows', async () => {
  const engine = new Engine()
  await engine.index([], false, false, false, true)
  for (let id = 0; id < 4; id++) {
    const ds = await engine.open({ id }),
      settings = ds.defaults
    const plan = makePlan(ds, settings, scale, { kind: 'surface', spec: stripSurface() })
    assert.equal(plan.allLines, true)
    assert.equal(plan.schema, 'linescan-workbench/plan-2')
    assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
    const job = { settings, scale, spec: plan.action.spec }
    const result = await inspectSurface(engine, job)
    const table = (await surfaceCSV(ds, job, result).text())
      .trim()
      .split('\r\n')
      .map(r => r.split(','))
    for (const r of table) assert.equal(r.length, table[0].length)
    assert.equal(table[1][table[0].indexOf('status')], ['正常', '正常', '超限', '测量不完整'][id])
    assert.equal(result.count, id === 2 ? 2 : 0)
    if (id === 2) {
      const [a, b] = result.spots
      assert.equal(result.flagged, 208)
      assert.deepEqual(a.box, { left: 90, right: 99, top: 324, bottom: 336 })
      near(a.peak, -1.2)
      near(b.peak, 0.9)
      near(a.count * result.pixelArea, 1.08)
      assert.deepEqual(table[1].slice(5, 9), ['90', '324', '3', '68'])
      const gray = await inspectSurface(engine, {
        ...job,
        spec: { ...job.spec, channel: 'image', tolerance: 22 },
      })
      assert.equal(gray.unit, '灰度')
      assert.equal(gray.count, 2)
      assert.equal(gray.flagged, 208)
    }
    if (id === 3) assert.equal(result.total - result.valid, 7 * 28)
    for (const bad of [
      { sign: 'toString' },
      { baseline: '__proto__' },
      { tolerance: -1 },
      { minimum: 0 },
      { minValid: null },
      { baseline: 'fixed' },
      { baseline: 'peer', peer: { name: '../hidden' } },
    ]) {
      const x = structuredClone(plan)
      Object.assign(x.action.spec, bad)
      assert.throws(() => readPlan(JSON.stringify(x), ds))
    }
  }
})
test('correlation registration recovers signed offsets, rejects ambiguous fits and propagates edge non-overlap', async () => {
  const e = new Engine(),
    idx = await e.index([], false, false, false, true)
  const peer = { name: idx.groups[0].name, dx: 0, dy: 0, radius: 14, reverse: false }
  const spec = {
    ...stripSurface(),
    baseline: 'peer',
    peer,
    box: { left: 32, right: 258, top: 16, bottom: 752 },
  }
  const run = async (id, overrides = {}) => {
    const ds = await e.open({ id })
    const request = { ...spec, ...overrides }
    const plan = makePlan(ds, ds.defaults, scale, { kind: 'surface', spec: request })
    assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
    return inspectSurface(e, { settings: ds.defaults, spec: request, scale })
  }
  await assert.rejects(() => run(0), /基准组/)
  const a = await run(1)
  assert.deepEqual([a.match.dx, a.match.dy, a.count, a.valid, a.rms], [-4, -7, 0, a.total, 0])
  near(a.match.score, 1)
  const b = await run(2)
  assert.deepEqual([b.match.dx, b.match.dy, b.count, b.flagged], [3, 5, 4, 528])
  assert.deepEqual(peerPosition(b.match, 90, 324), { col: 93, line: 329, frame: 3, row: 73 })
  const c = await run(1, {
    box: { top: 0, left: 0, right: 288, bottom: 768 },
    peer: { ...peer, radius: 0, dx: -4, dy: -7 },
  })
  assert.equal(c.match.score, null)
  assert.equal(c.valid, 284 * 761)
  assert.equal(c.count, 0)
  assert.equal(surfaceStatus(c).title, '测量不完整')
  await assert.rejects(() => run(3), /多解/)
  await assert.rejects(() => run(1, { box: stripSurface().box }), /匹配度不足/)
  await assert.rejects(() => run(2, { peer: { ...peer, radius: 5 } }), /边界/)
  await assert.rejects(() => run(1, { peer: { ...peer, radius: 0, dy: 1000 } }), /重叠/)
  await assert.rejects(() => run(1, { peer: { ...peer, name: 'missing' } }), /提供唯一/)
  assert.deepEqual(peerPosition({ ...b.match, reverse: true }, 90, 324), {
    col: 93,
    line: 438,
    frame: 4,
    row: 54,
  })
})
test('many disconnected candidates keep complete totals with bounded detail and numeric CSV safety', async () => {
  const { run } = sample(100, 100, (x, y) => (x % 2 === 0 && y % 2 === 0 ? x + y + 1 : 0))
  const s = await run({ baseline: 'fixed', level: 0, tolerance: 0 })
  assert.equal(s.count, 2500)
  assert.equal(s.spots.length, 1000)
  assert.equal(s.mask.filter(Boolean).length, 2500)
  assert.equal(s.spots[0].peak, 197)
  assert.equal(cell(-1.25), '-1.25')
  assert.equal(cell('=5'), "'=5")
  assert.equal(cell('a,b"c'), '"a,b""c"')
})

function paired(a, b) {
  a.engine.groups = [
    { id: 0, name: 'A' },
    { id: 1, name: 'B' },
  ]
  b.engine.active.id = 1
  a.engine.select = async () => b.engine
  const peer = { name: 'B', dx: 0, dy: 0, radius: 0, reverse: false, block: 5, center: true }
  const spec = { ...a.spec, baseline: 'peer', peer, tolerance: 0.5 }
  const job = { settings: a.settings, scale, spec }
  return { job, peer, run: (p = {}) => a.run({ ...spec, peer: { ...peer, ...p } }, scale) }
}

test('median blocks preserve source centres, scaled raw medians, opposite rows and edge coverage', async () => {
  const a = sample(21, 22, (x, y) =>
    x === 0 && y === 0 ? 10000 : 108 + (x >= 5 && x < 15 && y >= 10 && y < 15 ? 12 : 0),
  )
  const b = sample(21, 22, () => 100)
  const { run, job } = paired(a, b)
  const s = await run()
  assert.deepEqual(
    [s.total, s.valid, s.blocks.partial, s.count, s.flagged, s.pixelArea],
    [25, 16, 9, 1, 2, undefined],
  )
  near(s.blocks.median, 0.8)
  near(s.spots[0].mean, 1.2)
  assert.deepEqual(s.spots[0].box, { left: 5, top: 10, right: 15, bottom: 15 })
  assert.deepEqual([s.spots[0].col, s.spots[0].line], [7, 12])
  assert.deepEqual(s.firstMissing, { col: 20, line: 2 })
  assert.ok(surfaceStatus(s).incomplete && surfaceStatus(s).rejected)
  const [header, peak] = (await surfaceCSV(a.engine.active, job, s).text())
    .trim()
    .split(/\r?\n/)
    .map(x => x.split(','))
  assert.equal(header.length, peak.length)
  assert.equal(peak[header.indexOf('blocks')], '2')
  near(Number(peak[header.indexOf('raw_difference')]), 2)
  const rows = (await (await blocksCSV(a.engine.active, job, s)).text())
    .trim()
    .split(/\r?\n/)
    .map(x => x.split(','))
  assert.equal(rows.length, 26)
  assert.ok(rows.every(r => r.length === rows[0].length))
  assert.equal(rows[1][rows[0].indexOf('current_points')], '25')
  assert.equal(rows[5][rows[0].indexOf('full')], 'false')
  const reverse = await run({ reverse: true, center: undefined })
  near(reverse.max, 2)
  assert.equal(peerPosition(reverse.match, 7, 12).row, 9)
})

test('paired blocks require sufficient coverage on both sides and a minimum of nine to centre', async () => {
  const a = sample(15, 15, () => 4),
    b = sample(15, 15, (x, y) => (x < 2 && y < 5 ? NaN : 5))
  const { run } = paired(a, b)
  const s = await run({ center: undefined })
  assert.equal(s.valid, 8)
  assert.equal(s.blocks.refCount[0], 15)
  assert.ok(Number.isNaN(s.delta[0]))
  await assert.rejects(() => run(), /不足 9/)
  await assert.rejects(() => run({ block: 4 }), /分块/)
  await assert.rejects(() => run({ block: undefined }), /分块/)
  await assert.rejects(() => run({ pass: true }), /手动偏移/)
  await assert.rejects(() => run({ pass: true, reverse: true }), /过车/)
  await assert.rejects(() => run({ block: 31 }), /选区不足/)
})

test('a registered pass with weak texture requires review even when a fixed limit is exceeded', async () => {
  const a = sample(20, 20, () => 10),
    b = sample(20, 20, () => 0)
  const { run } = paired(a, b)
  const gray = mono(new Uint8Array(400).fill(82), 20, 20, 'image')
  for (const { engine: e } of [a, b]) {
    const layer = e.layer
    e.layer = async (f, ch) => (ch === 'image' ? gray : layer(f, ch))
    e.active.defaults.image = { type: 'BMP', rgb: false }
  }
  Object.assign(a.engine.active, { presets: 'out', other: 'in', otherId: 1 })
  b.engine.active.presets = 'in'
  a.engine.match = (frame, row, col) => ({ frame: 7, row: 19 - row, col })
  const s = await run({ pass: true, reverse: true, center: undefined })
  assert.equal(s.match.score, null)
  assert.equal(s.count, 1)
  const state = surfaceStatus(s)
  assert.ok(state.uncertain && state.incomplete && !state.rejected)
  assert.deepEqual(peerPosition(s.match, 6, 3), { col: 6, line: 16, frame: 7, row: 16 })
})

test('regional plans fail closed in older readers and leave original peer formats intact', async () => {
  const e = new Engine(),
    idx = await e.index([], false, false, false, true),
    ds = await e.open({ id: 1 })
  const peer = {
    name: idx.groups[0].name,
    dx: 0,
    dy: 0,
    radius: 14,
    reverse: false,
    block: 5,
    center: true,
  }
  const spec = {
    ...stripSurface(),
    baseline: 'peer',
    peer,
    box: { left: 32, right: 257, top: 16, bottom: 751 },
  }
  const plan = makePlan(ds, ds.defaults, scale, { kind: 'surface', spec })
  assert.ok(plan.schema.endsWith('plan-3'))
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  assert.throws(() => readPlan(JSON.stringify(plan).replace('plan-3', 'plan-2'), ds), /版本/)
  const s = await inspectSurface(e, { settings: ds.defaults, spec, scale })
  assert.deepEqual([s.match.dx, s.match.dy, s.valid, s.count, s.rms], [-4, -7, s.total, 0, 0])
  const [header, summary] = (await surfaceCSV(ds, { spec, settings: ds.defaults, scale }, s).text())
    .trimEnd()
    .split(/\r?\n/)
    .map(x => x.split(','))
  assert.equal(header.length, summary.length)
})

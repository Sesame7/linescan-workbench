import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { sweep } from '../app/sweep.ts'
import {
  grade,
  interval,
  checkSpec,
  INVALID,
  UNRATED,
  PASS,
  LOW,
  HIGH,
  BRIEF_LOW,
  BRIEF_HIGH,
} from '../app/series.ts'
import { seriesCSV } from '../app/series-output.ts'
import { sectionMeasure } from '../app/profile-tools.ts'
import { input, open, pgm, tiff } from './helpers.mjs'

const e = new Engine()
await e.index([], false, true)
const engine = await e.select({ id: 0 })
const ds = engine.active
const scale = { column: 0.1, pitch: 0.1, z: 0.1 }
const job = {
  settings: ds.defaults,
  scale,
  spec: { channel: 'height', start: 441, end: 1008, tool: 'groove', pins: [140, 276] },
}
const rule = { metric: 'width', low: 7.9, high: 8.1, minValid: 95, consecutive: 3 }
test('the machined groove gives two precise, navigable end runs at full resolution', async () => {
  const progress = []
  const s = await sweep(engine, job, (done, total) => progress.push([done, total]))
  assert.deepEqual(progress[0], [0, 567])
  assert.deepEqual(progress.at(-1), [567, 567])
  const g = grade(s, rule)
  assert.deepEqual(
    [g.count, g.valid, g.invalid, g.over, g.brief, g.verdict],
    [567, 567, 0, 42, 0, '超限'],
  )
  assert.deepEqual(
    g.events.map(i => interval(s, g, i)),
    [
      { start: 0, end: 21, kind: LOW, worst: 0 },
      { start: 546, end: 567, kind: LOW, worst: 566 },
    ],
  )
  assert.equal(g.values[768 - 441], 8)
  assert.equal(s.values[1][768 - 441], -3)
  const straight = await sweep(engine, { ...job, spec: { ...job.spec, start: 466, end: 983 } })
  const ok = grade(straight, rule)
  assert.deepEqual(
    [ok.valid, ok.mean, ok.min, ok.max, ok.deviation, ok.verdict],
    [517, 8, 8, 8, 0, '正常'],
  )
  assert.equal(grade(s, { ...rule, low: null, high: null }).verdict, '未设限')
  const csv = (await (await seriesCSV(ds, job, s, g)).text())
    .trim()
    .split('\r\n')
    .map(r => r.split(','))
  assert.equal(csv.length, 568)
  const a = csv[0].indexOf('half_a_column'),
    b = csv[0].indexOf('half_b_column')
  assert.ok(a > 0 && b === a + 1)
  const mid = csv[768 - 441 + 1]
  assert.equal(Number(mid[b]) - Number(mid[a]), 80)
  assert.equal(Number(mid[a]), s.leftEdges[768 - 441])
  assert.equal(Number(mid[b]), s.rightEdges[768 - 441])
  assert.ok(csv.every(r => r.length === csv[0].length))
  assert.deepEqual(csv[768 - 441 + 1].slice(0, 13), [
    '768',
    '13',
    '0',
    '正常',
    '',
    '100',
    'width',
    '8',
    'mm',
    '8',
    'mm',
    '-3',
    'mm',
  ])
  assert.equal(csv[1][3], '偏低')
})
test('all profile tools reproduce interactive results, with reversed pins and cropped buffers', async () => {
  for (const [tool, pins, line] of [
    ['step', [74, 52, 126, 144], 768],
    ['arc', [258, 158], 1140],
    ['extrema', [150, 220], 769],
    ['profileLine', [145, 190], 746],
    ['difference', [305, 172], 776],
    ['groove', [276, 140], 556],
  ]) {
    const spec = { ...job.spec, tool, pins, start: line, end: line + 1 }
    const s = await sweep(engine, { ...job, spec })
    const single = sectionMeasure(tool, await engine.section(line, 'height', ds.defaults), pins, scale)
    assert.equal(s.failure[0], 0, tool)
    s.fields.forEach((field, i) => {
      const m = single.readings[i]
      assert.equal(m.unit, field.unit, tool)
      assert.ok(Math.abs(s.values[i][0] - m.value) < 1e-8, tool + ' ' + field.id)
    })
  }
  const raw = await sweep(engine, { ...job, scale: {} })
  assert.deepEqual(
    raw.fields.map(f => f.unit),
    ['px', '原始单位'],
  )
  assert.equal(raw.values[0][768 - 441], 80)
})
test('limits are inclusive, opposite excursions, gaps and weak coverage break streaks', () => {
  const data = [0.1 + 0.2, 0.2, 0.1, 0.19, 0.4, 0.4, 0.1, NaN, 0.1, 0.25, 0.31, 0.32, 0.31, 0.33]
  const s = {
    fields: [{ id: 'mean' }],
    values: [Float64Array.from(data)],
    coverage: new Float64Array(data.length).fill(100),
    failure: new Uint8Array(data.length),
  }
  s.coverage[12] = 69
  const g = grade(s, { metric: 'mean', low: 0.2, high: 0.3, minValid: 70, consecutive: 2 })
  assert.deepEqual(
    [...g.state],
    [
      PASS,
      PASS,
      LOW,
      LOW,
      HIGH,
      HIGH,
      BRIEF_LOW,
      INVALID,
      BRIEF_LOW,
      PASS,
      HIGH,
      HIGH,
      INVALID,
      BRIEF_HIGH,
    ],
  )
  assert.deepEqual([g.over, g.invalid, g.brief], [6, 2, 3])
  const neutral = grade(s, { ...g.rule, low: null, high: null })
  assert.equal(neutral.state[0], UNRATED)
  assert.equal(neutral.verdict, '测量不完整')
  assert.deepEqual(grade(s, { ...g.rule, low: null }).events, [4, 10])
  assert.throws(() => grade(s, { ...g.rule, low: 1 }), /下限/)
  assert.throws(() => grade(s, { ...g.rule, consecutive: 0 }), /连续/)
  s.coverage[6] = 69
  const separate = grade(s, g.rule)
  assert.deepEqual(separate.gaps, [6, 7, 12])
  assert.equal(interval(s, separate, 6).end, 7)
})
test('blank frames, weak coverage, flat lines and decode errors are distinct from a pass', async () => {
  const spec = { channel: 'height', start: 63, end: 212, tool: 'band', pins: [0, 415] }
  const s = await sweep(engine, { ...job, spec })
  const g = grade(s, { ...rule, metric: 'mean', low: null, high: null })
  assert.equal(g.invalid, 70)
  assert.equal(s.reasons[s.failure[1]], '缺帧')
  assert.equal(s.coverage[205 - 63], 800 / 416)
  assert.equal(g.gaps.length, 2)
  const t = await sweep(engine, { ...job, spec: { ...job.spec, start: 0, end: 10 } })
  assert.equal(grade(t, rule).invalid, 10)
  const faulty = {
    active: ds,
    layer() {
      throw Error('broken')
    },
  }
  const failed = await sweep(faulty, job)
  assert.equal(failed.reasons[failed.failure[0]], '读取失败')
})
test('paired X and R, frame lag, orientation and filtering retain source identity in exported rows', async () => {
  const { engine, settings, ds } = await open(
    [7, 8, 9].flatMap(n => [
      input(
        `scan_${n}.pgm`,
        pgm(3, 2, (_, y) => n + y),
      ),
      input(`scan_${n}_R.tif`, tiff({ width: 3, values: [n, n, n, n, n + 2, n] })),
      ...(n === 8 ? [] : [input(`scan_${n}_X.tif`, tiff({ width: 3, values: [0, 1, 2, 0, 1, 2] }))]),
    ]),
  )
  Object.assign(settings, { offset: 1, reverse: true, floor: 8 })
  const j = {
    settings,
    scale: { x: 2, z: 0.5 },
    spec: { channel: 'height', tool: 'band', pins: [0, 2], start: 0, end: 6 },
  }
  const s = await sweep(engine, j)
  const g = grade(s, { ...rule, metric: 'mean', low: null, high: null, minValid: 50 })
  assert.deepEqual([...s.coverage], [100 / 3, 0, 0, 100, 100, 0])
  assert.equal(g.invalid, 4)
  const csv = (await (await seriesCSV(ds, j, s, g)).text()).trim().split('\r\n')
  assert.match(csv[1], /^0,7,1,无法测量,有效率不足,.*?,mean,,mm,4.5,mm/)
  assert.match(csv[2], /^1,8,0,无法测量,缺少 X,/)
  assert.match(csv[4], /^3,9,0,未判定,,100,mean,4.5,mm/)
  assert.match(csv[6], /^5,10,0,无法测量,缺帧,/)
  const gray = await sweep(engine, { ...j, spec: { ...j.spec, channel: 'image' } })
  assert.deepEqual([...gray.values[0]], [7, 8, 8, 9, 9, 10])
  assert.equal(gray.fields[0].unit, '')
})
test('X reversals cannot silently switch from calibrated units to column widths', async () => {
  const { engine, settings } = await open([
    input('scan_1_R.tif', tiff({ width: 3, values: [9, 1, 9, 9, 1, 9] })),
    input('scan_1_X.tif', tiff({ width: 3, values: [0, 1, 2, 0, 2, 1] })),
  ])
  const j = {
    settings,
    scale: { x: 0.5, z: 1, column: 4 },
    spec: { channel: 'height', tool: 'groove', pins: [0, 2], start: 0, end: 2 },
  }
  const s = await sweep(engine, j)
  assert.equal(s.values[0][0], 0.5)
  assert.equal(grade(s, rule).invalid, 1)
  assert.equal(s.reasons[s.failure[1]], 'X 坐标不单调')
})
test('bounds, invalid fits and cancellation never silently shorten the requested range', async () => {
  for (const change of [
    { start: -1 },
    { end: 1537 },
    { tool: '__proto__' },
    { pins: [2, 416] },
    { pins: [1, 2] },
    { tool: 'step', pins: [1, 3, 2, 6] },
    { channel: 'image', tool: 'arc' },
  ])
    assert.throws(() => checkSpec(ds, { ...job.spec, ...change }))
  await assert.rejects(
    sweep(engine, job, () => {
      throw Error('cancelled')
    }),
    /cancelled/,
  )
})
test('a cross-block RAW excursion keeps file row numbers and the requested range is never sampled', async () => {
  const n = 2_000_017
  const bytes = new Uint8Array(n + 4).fill(10)
  bytes.set([11, 13, 17, 12], 4 + 999998)
  const e = new Engine()
  await e.index([input('long.raw', bytes)])
  const ds = await e.open({
    id: 0,
    raw: { cols: 1, format: 'u1', mode: 'image', little: true, skip: 4, stride: 0 },
  })
  assert.equal(ds.streamLines, n)
  assert.equal(ds.rows, 1_000_000)
  const spec = { channel: 'image', tool: 'band', pins: [0, 0], start: 999997, end: 1000003 }
  const job = { spec, settings: ds.defaults, scale: {} }
  const s = await sweep(e, job)
  assert.deepEqual([...s.values[0]], [10, 11, 13, 17, 12, 10])
  const g = grade(s, { metric: 'mean', low: null, high: 10, consecutive: 4, minValid: 100 })
  assert.equal(g.over, 4)
  const csv = (await (await seriesCSV(ds, job, s, g)).text()).trim().split('\r\n')
  assert.match(csv[4], /^1000000,1,1000000,偏高,.*?,999998,1000001,1000000,/)
  assert.throws(() => checkSpec(ds, { ...spec, start: 0, end: n }), /200 万/)
  const tail = await sweep(e, { ...job, spec: { ...spec, start: n - 1, end: n } })
  assert.equal(tail.values[0][0], 10)
})

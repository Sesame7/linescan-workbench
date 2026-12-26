import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capture, simulate } from '../scripts/simulate.mjs'
import { input, open, pgm } from './helpers.mjs'
import { alignChannels, defaultAlignment, alignmentStatus, alignmentCSV } from '../app/alignment.ts'
import { inspectTiming, defaultTiming, checkTiming } from '../app/timing.ts'
import { readPlan, makePlan } from '../app/plan.ts'
import { unpack } from '../app/suite.ts'
import { runGroup } from '../app/batch.ts'
const job = (ds, patch = {}) => ({
  settings: { ...ds.defaults, offset: 100 },
  spec: { ...defaultAlignment(ds), ...patch },
})
test('registration works across frames and contrast inversion without inheriting the current offset', async () => {
  for (const lag of [-256, -19, 0, 23, 149, 256]) {
    const { engine, ds } = await open(capture(lag))
    const r = await alignChannels(engine, job(ds))
    assert.equal(r.good, 2)
    assert.equal(r.estimate, lag)
    assert.equal(r.reason, '')
    assert.equal(alignmentStatus(r, lag).verdict, '未设限')
    assert.equal(ds.defaults.offset, 0)
    assert.ok(r.sections.every(v => v.coverage >= 0.55 && v.score > 0.7))
  }
})
test('lags at the search boundary, uninformative data and ambiguous repeats cannot be applied', async () => {
  const { engine, ds } = await open(capture(31))
  const a = await alignChannels(engine, job(ds, { radius: 31 }))
  assert.ok(a.reason)
  assert.equal(a.sections[0].issue, '触及搜索边界')
  await assert.rejects(() => alignChannels(engine, job(ds, { tolerance: -1 })), /允许误差/)
  await assert.rejects(() => alignChannels(engine, job(ds, { radius: 9000 })), /搜索半径/)
  for (const repeated of [true, false]) {
    const src = pgm(16, 512, (x, y) => (repeated ? (y % 20 < 10 ? 150 : 3) : 50))
    const b = await open([input('pair_gray.pgm', src), input('pair_height.pgm', src)])
    const r = await alignChannels(b.engine, job(b.ds, { radius: 40, tolerance: 1 }))
    assert.ok(r.reason)
    assert.equal(r.good, 0)
    assert.equal(r.estimate, null)
    assert.equal(alignmentStatus(r, 0).verdict, '需复核')
    assert.equal(r.sections[0].issue, repeated ? '存在相似位置' : '有效共同特征不足')
  }
})
test('local disagreement remains measurable, reproducible and exportable without updating a pairing', async () => {
  const { engine, ds } = await open(capture(-21, true))
  const q = job(ds, { windows: 4, tolerance: 1, radius: 320 })
  const origin = makePlan(ds, { ...ds.defaults, offset: -21 }, {}, { kind: 'alignment', spec: q.spec })
  assert.equal(origin.allLines, true)
  const plan = readPlan(JSON.stringify(origin), ds)
  const r = await alignChannels(engine, { spec: plan.action.spec, settings: ds.defaults })
  assert.deepEqual(
    r.sections.map(v => v.offset),
    [-21, -21, -15, -15],
  )
  assert.equal(r.reason, '局部偏移不一致')
  const status = alignmentStatus(r, plan.settings.offset)
  assert.equal(status.verdict, '超限')
  assert.equal(status.outside[0].start, 1536)
  assert.match(await alignmentCSV(ds, r, plan.settings).text(), /1536,2303,0,159,5,0,-15,/)
  assert.equal(ds.defaults.offset, 0)
})
const timing = (e, spec = {}, file) =>
  inspectTiming(e, { spec: { ...defaultTiming(), ...spec }, bytes: 4e6, file })
test('synchronized clocks recover the known period, speed and physical pitch, and retain raw order', async () => {
  for (const fault of [false, true]) {
    const { engine, ds, index } = await open(capture(23, fault))
    assert.equal(index.groups.length, 1)
    assert.equal(index.skipped, 0)
    assert.equal(ds.files, 17)
    assert.match(ds.timing, /\.timing\.csv$/)
    const r = await timing(engine, { scale: 0.02 })
    assert.equal(r.interval, 200)
    assert.equal(r.pulses, 5)
    assert.equal(r.speed, 500)
    assert.equal(r.pitch, 0.1)
    assert.equal(r.uniform, !fault)
    assert.equal(r.bad, fault ? 54 : 0)
    assert.equal(r.missing, fault ? 3 : 0)
    assert.equal(r.spec.require, 'both')
    if (fault) {
      assert.deepEqual(
        r.issues.map(v => [v.start, v.end, v.why]),
        [
          [384, 384, '周期偏差'],
          [522, 522, '脉冲停滞'],
          [523, 523, '脉冲偏差'],
          [815, 815, '脉冲反向'],
          [1000, 1049, '脉冲偏差'],
          [1950, 1952, '缺少记录'],
        ],
      )
      assert.match(await r.csv.text(), /384,2,0,\d+,802,/)
    }
  }
})
test('timing files have unambiguous names, declared units and precise integer nanoseconds', async () => {
  const log =
    'frame\trow\ttimestamp_ns\tencoder\n' +
    Array.from({ length: 10 }, (_, i) =>
      [12 + Math.floor(i / 5), i % 5, 1700000000000000000n + BigInt(i * 158555), 100 - i * 4].join('\t'),
    ).join('\n')
  const pics = [input('scan12.pgm', pgm(8, 5)), input('scan13.pgm', pgm(8, 5))]
  const { engine } = await open([...pics, input('scan.timing.tsv', log)])
  const r = await timing(engine, { scale: 0.05 })
  assert.equal(r.sign, -1)
  assert.equal(r.pitch, 0.2)
  assert.ok(Math.abs(r.interval - 158.555) < 1e-9)
  assert.equal(r.uniform, true)
  assert.equal((await timing(engine, { direction: 1 })).bad, 9)
  const other = await open([...pics, input('scan.timing.tsv', log), input('Scan.timing.csv', log)])
  assert.equal(other.index.skipped, 2)
  assert.ok(!other.ds.timing)
  await assert.rejects(() => timing(other.engine), /同名/)
  const manual = text => new File([text], 'log.csv')
  const broken = text => timing(other.engine, {}, manual(text))
  await assert.rejects(() => broken('line,time\n0,1\n1,2'), /时间戳单位/)
  await assert.rejects(() => broken('line,time_us\n0,1\n10,2'), /超出/)
  await assert.rejects(() => broken('line,time_us\n0,1\n1,NaN'), /记录 2/)
  await assert.rejects(() => broken('line,time_us,time_ms\n0,1,2\n1,2,3'), /重复字段/)
  await assert.rejects(
    () => timing(other.engine, { require: 'both' }, manual('line,time_us\n0,1\n1,2')),
    /编码器/,
  )
  const manualResult = await broken('line,time_ms\n0,0\n2,2\n1,1\n2,2\n2,3\n3,3\n4,')
  assert.equal(manualResult.missing, 5)
  assert.equal(manualResult.interval, 1000)
  assert.deepEqual(
    manualResult.issues.map(x => x.why),
    ['行号倒退 · 时间未递增', '重复行号', '时间未递增', '时间缺失', '缺少记录'],
  )
  assert.throws(() => checkTiming({ ...defaultTiming(), scale: 0 }), /正数/)
  assert.throws(() => checkTiming({ ...defaultTiming(), tolerance: 100 }), /偏差比例/)
})
test('simulator ZIP and portable suite distinguish ideal and disrupted scans in the same run', async () => {
  const contents = await simulate()
  assert.throws(() => capture(300), /模拟偏移/)
  const { engine, ds } = await open([input('set.zip', contents['acquisition.zip'])])
  const suite = unpack(contents['commission.lsw.json'], ds)
  const run = id => runGroup(engine, { suite, target: { name: 'sample', args: { id } }, bytes: 3000000 })
  const a = await run(0),
    b = await run(1)
  assert.deepEqual(
    a.items.map(i => i.status),
    ['ok', 'ok', 'ok'],
  )
  assert.deepEqual(
    b.items.map(i => i.status),
    ['over', 'over', 'review'],
  )
  assert.deepEqual(
    b.items.map(i => i.line),
    [1536, 384, 1180],
  )
  assert.equal(b.items[1].mean, 57)
  assert.ok(b.items.every(i => i.csv))
  assert.equal((await inspectTiming(engine, { spec: defaultTiming(), bytes: 100 })).csv, undefined)
})

test('Profile header values keep the sensor counter, raw time ticks and zero encoder without inferring a speed', async () => {
  const sample =
    'Profile\nFrame Count,Column Count\n10,5\nFrame,Time,Encoder,Axis,-2,-1,0,1,2\n' +
    Array.from({ length: 10 }, (_, i) =>
      [i + 5 + (i > 6 ? 1 : 0), 3900987654 + i * 4025, 0, 'Z', 1, 2, -8, 5, -1].join(','),
    ).join('\n')
  const { engine, ds, settings } = await open([input('sensor.csv', sample)])
  assert.ok(ds.embedded.clock)
  assert.deepEqual((await engine.probe({ line: 2, col: 3 }, settings)).sensor, {
    clock: 3900995704,
    counter: 7,
    encoder: 0,
  })
  const r = await timing(engine, { native: true })
  assert.equal(r.axis, '刻度')
  assert.equal(r.interval, 4025)
  assert.equal(r.speed, null)
  assert.equal(r.uniform, false)
  assert.equal(r.idle, true)
  assert.deepEqual(
    r.issues.map(v => [v.start, v.why]),
    [[7, '采集帧号不连续']],
  )
  assert.match(await r.csv.text(), /sensor_frame,time_ticks,from_start_ticks,delta_ticks/)
  await assert.rejects(() => timing(engine, {}), /同名/)
  const external = new File(['line,timestamp_ms\n0,0\n1,12'], 't.csv')
  await assert.rejects(() => timing(engine, { native: true }, external), /内置时序/)
})
test('within-tolerance variable encoder advances cannot be applied as a uniform spatial pitch', async () => {
  const { engine } = await open([input('a.pgm', pgm(12, 10))])
  const rows = Array.from({ length: 10 }, (_, i) => i + ',' + (100 * i + (i % 2)))
  const t = await timing(
    engine,
    { scale: 0.002 },
    new File(['line,encoder\n' + rows.join('\n')], 'test.csv'),
  )
  assert.equal(t.bad, 0)
  assert.equal(t.uniform, false)
})

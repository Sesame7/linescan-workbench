import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Engine } from '../app/data.ts'
import { layout } from '../app/source-layout.ts'
import { inspectScan } from '../app/inspection.ts'
import { inspectTiming } from '../app/timing.ts'
import { simulateFiles, simulation } from '../app/simulation.ts'
import { lineSchema, LineStream, linesOf } from '../app/line-stream.ts'
import {
  eventDefaults,
  sampleEvents,
  scenarioSchema,
  simulationChecks,
  validateScenario,
} from '../app/scenario.ts'
import { pgm, input, open } from './helpers.mjs'
import { unpack } from '../app/suite.ts'
import { projectIdentity } from '../app/evidence.ts'

const base = (ds, box, events) => ({
  schema: scenarioSchema,
  input: layout(ds),
  box,
  settings: ds.defaults,
  scale: {},
  seed: 20240301,
  periodUs: 5000,
  pulses: 10,
  events,
})
const plan = JSON.parse(await readFile('docs/plans/strip.lsw-sim.json', 'utf8'))
async function strip() {
  const e = new Engine()
  await e.index([], false, false, false, true)
  const ds = await e.open({ id: 0 })
  return { e, ds }
}
test('paired recordings preserve original content and expose the injected faults to actual acquisition checks', async () => {
  const { e, ds } = await strip()
  const before = await projectIdentity(e)
  const job = base(ds, plan.box, sampleEvents(ds, plan.box))
  assert.deepEqual(validateScenario(ds, job), plan)
  const { files, truth } = await simulateFiles(e, job)
  assert.equal(truth.events[9].changed_height, 2204)
  assert.equal(truth.events[5].changed_height, 0)
  assert.equal(truth.events[6].changed_image, 6464)
  const audit = JSON.parse(await files.find(([name]) => name === 'verification.json')[1].text())
  const repeated = audit.events.find(f => f.kind === 'hold')
  assert.deepEqual([repeated.control, repeated.faults, repeated.added], [12, 38, 26])
  assert.equal(audit.events.find(f => f.kind === 'drop').added, 38)
  assert.equal(audit.events.find(f => f.kind === 'speed').added, 38)
  assert.equal(audit.events.find(f => f.kind === 'relief').status, 'no_rule')
  const original = await e.layer(1, 'image')
  const pixels = original.data.slice()
  const seen = []
  const zip = await simulation(e, plan, (n, total) => seen.push(n / total))
  assert.ok(seen.every((f, i) => i === 0 || f >= seen[i - 1]))
  assert.equal(seen.at(-1), 1)
  assert.deepEqual(original.data, pixels)
  assert.equal(await projectIdentity(e), before)
  const { engine, index, ds: control } = await open([input('copies.zip', zip)])
  assert.equal(index.groups.length, 2)
  assert.equal(control.recording.simulated.role, 'control')
  assert.equal(control.recording.missing, 0)
  assert.deepEqual(
    (await engine.layer(1, 'image')).data.slice(0, original.data.length),
    Float64Array.from(pixels),
  )
  const checks = simulationChecks(control)
  assert.deepEqual(unpack(await files.at(-1)[1].text(), control), checks)
  const spec = checks.tasks[0].plan.action.spec
  assert.equal((await inspectTiming(engine, { spec, bytes: 0 })).issues.length, 0)
  const faulty = await engine.open({ id: 1 })
  assert.equal(faulty.recording.missing, 38)
  assert.equal(faulty.recording.simulated.role, 'faults')
  const timing = await inspectTiming(engine, { spec, bytes: 0 })
  assert.equal(timing.missing, 38)
  assert.equal(timing.issues[0].start, 19)
  const report = await inspectScan(engine, faulty.defaults)
  const intervals = (kind, c) =>
    report.findings.filter(f => f.kind === kind && f.channel === c).map(f => [f.start, f.end])
  assert.deepEqual(intervals('missingLine', 'image'), [[19, 57]])
  assert.deepEqual(intervals('missingLine', 'height'), [[19, 57]])
  const echo = plan.events[7]
  assert.deepEqual(intervals('empty', 'height'), [[echo.start, echo.end]])
  assert.ok(intervals('repeated', 'image').some(([lo, hi]) => lo <= 96 && hi >= 134))
  const read = async f => {
    const stream = new LineStream(),
      rows = new Map()
    for await (const s of linesOf(f)) {
      const row = stream.accept(s)
      if (row) rows.set(row.seq, row)
    }
    assert.equal(stream.finish().received, 730)
    return rows
  }
  const rows = await read(files[1][1])
  assert.equal(rows.get(210).encoder, 1710)
  assert.equal(rows.get(211).encoder, 2110)
  assert.equal(rows.get(249).encoder, 2495)
  assert.equal(rows.get(287).encoder, 2870)
  assert.equal(rows.get(767).timestamp_us, 767 * 5000 + 15000)
  assert.equal(rows.has(19), false)
  assert.deepEqual(rows.get(133).image, rows.get(95).image)
  assert.deepEqual(rows.get(133).height, rows.get(95).height)
  const trace = (await files[4][1].text())
    .trim()
    .split('\n')
    .map(s => JSON.parse(s))
  assert.equal(trace[20].source_line, null)
  assert.equal(trace[115].source_line, 95)
  assert.deepEqual(trace[115].image, { frame: 1, row: 95 })
  assert.equal(trace[249].source_line, 250)
  await assert.rejects(
    simulateFiles(e, job, () => {
      throw Error('stop')
    }),
    /stop/,
  )
})

test('offset, X, missing samples, signed relief and device indices survive a non-zero crop', async () => {
  const lines = [{ schema: lineSchema, first: 810, columns: 8, image: 8, height: true, x: true }]
  for (let i = 0; i < 60; i++) {
    const range = fn => Array.from({ length: 8 }, (_, x) => fn(x))
    lines.push({
      seq: 810 + i,
      image: range(x => i + x),
      height: range(x => i * 100 + x),
      x: range(x => (x === 2 ? null : x / 10)),
    })
  }
  lines.push({ end: 869 })
  const { engine, ds } = await open([
    input('scan.lsw.jsonl', lines.map(l => JSON.stringify(l)).join('\n')),
  ])
  const box = { left: 1, right: 6, top: 10, bottom: 50 }
  const job = base(ds, box, [
    { kind: 'relief', start: 2, end: 10, left: 0, right: 3, amount: -0.125 },
    { kind: 'echo', start: 12, end: 14, left: 1, right: 4 },
    { kind: 'noise', start: 17, end: 20, left: 2, right: 4, amount: 0.5 },
    { kind: 'gain', start: 22, end: 23, left: 0, right: 5, amount: 100 },
    { kind: 'drop', start: 38, end: 40 },
  ])
  job.settings = { ...job.settings, offset: 3 }
  const records = async q => {
    const { files, truth } = await simulateFiles(engine, q)
    const rows = async i =>
      (await files[i][1].text())
        .trim()
        .split('\n')
        .map(s => JSON.parse(s))
    return { truth, control: await rows(0), faults: await rows(1), trace: await rows(4) }
  }
  const { truth, control, faults, trace } = await records(job)
  assert.equal(truth.source_column, 1)
  assert.equal(truth.events[0].changed_height, 16)
  assert.equal(truth.events[1].changed_x, 4)
  assert.equal(truth.events[1].changed_height, 4)
  assert.equal(faults[0].first, 10)
  assert.equal(faults.at(-1).end, 49)
  assert.equal(faults[1].seq, 10)
  assert.equal(faults[1].timestamp_us, 0)
  assert.deepEqual(faults[1].image, [11, 12, 13, 14, 15])
  assert.deepEqual(control[3].height, [1501, null, 1503, 1504, 1505])
  assert.deepEqual(faults[3].height, [1500.875, null, 1502.875, 1504, 1505])
  assert.deepEqual(faults[13].x, [0.1, null, null, null, 0.5])
  assert.deepEqual(faults[23].image, Array(5).fill(255))
  assert.deepEqual(trace[2].image, { frame: 1, row: 12 })
  assert.equal(trace[2].source_seq, 822)
  assert.deepEqual(trace[2].height, { frame: 1, row: 15 })
  assert.equal(trace[38].encoder, null)
  assert.deepEqual((await records(job)).faults, faults)
  assert.notDeepEqual((await records({ ...job, seed: 72 })).faults[18], faults[18])
  assert.ok(Math.abs(faults[18].height[2] - control[18].height[2]) <= 0.5)
})
test('simulation rejects incompatible geometry, unsupported channels and overlapping or empty intervals', async () => {
  const { engine, ds } = await open([input('中文.pgm', pgm(16, 80))])
  const box = { left: 0, right: 16, top: 0, bottom: 80 }
  const bad = patch => assert.throws(() => validateScenario(ds, { ...job, ...patch }))
  const job = base(ds, box, sampleEvents(ds, box))
  assert.ok(job.events.every(e => !['noise', 'echo', 'relief'].includes(e.kind)))
  const valid = validateScenario(ds, job)
  assert.ok(!JSON.stringify(valid).includes('中文'))
  for (const patch of [
    { input: { ...job.input, cols: 8 } },
    { seed: -1 },
    { periodUs: 0.5 },
    { pulses: 0 },
    { events: [] },
    { events: [null] },
    { events: [{ kind: 'toString', start: 0, end: 1 }] },
    { events: [{ kind: 'drop', start: 0, end: 80 }] },
    { events: [{ kind: 'hold', start: 0, end: 2 }] },
    {
      events: [
        { kind: 'drop', start: 0, end: 40 },
        { kind: 'drop', start: 40, end: 80 },
      ],
    },
    { events: [{ kind: 'gain', start: 0, end: 2, left: 0, right: 17, amount: 0.5 }] },
    { events: [{ kind: 'noise', start: 0, end: 8, left: 0, right: 8, amount: 2 }] },
    {
      events: [
        { kind: 'pulse', start: 3, end: 5 },
        { kind: 'delay', start: 4, end: 5, amount: 5 },
      ],
    },
    { events: [{ kind: 'speed', start: 1, end: 4, amount: 10 }] },
  ])
    bad(patch)
  const file = await simulateFiles(engine, base(ds, box, [eventDefaults(ds, box, 'blur')]))
  assert.ok(file.truth.events[0].changed_image > 0)
  assert.throws(() => sampleEvents(ds, { ...box, bottom: 39 }))
  assert.throws(() =>
    new LineStream().accept(
      JSON.stringify({ schema: lineSchema, first: 1, columns: 1, image: 8, simulated: true }),
    ),
  )
})

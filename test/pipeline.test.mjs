import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync, unzipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { planeFrames } from '../scripts/laser-standards.mjs'
import { motionSample } from '../scripts/motion-sample.mjs'
import { runGroup, evaluate, regenerate } from '../app/batch.ts'
import { suiteOf, unpack, toJSON, sequence, collection, mergeTasks, newRun } from '../app/suite.ts'
import { reportHTML, readHistory, historyText, summaryCSV, archive } from '../app/batch-output.ts'
import { makePlan } from '../app/plan.ts'
import { defaults } from '../app/processing.ts'

const sample = name =>
  readFileSync(new URL('../docs/plans/' + name + '.lsw.json', import.meta.url), 'utf8')
const camera = () => open([input('camera.zip', zipSync(planeFrames(), { level: 1 }))])
const feed = () => open([input('feed.zip', zipSync(motionSample(), { level: 1 }))])
const job = (suite, id = 0, bytes = 0) => ({ suite, target: { name: 'case', args: { id } }, bytes })
test('a generated source is always explicit and checks cannot be silently moved to raw input', async () => {
  const { ds } = await camera()
  const suite = unpack(sample('laser-steps'), ds)
  assert.equal(suite.schema, sequence)
  assert.equal(suite.tasks.length, 3)
  assert.deepEqual(unpack(toJSON(suite), ds), suite)
  for (const mutate of [
    s => (s.schema = collection),
    s => s.tasks.splice(1),
    s => s.tasks.reverse(),
    s => delete s.tasks[2].from,
    s => (s.tasks[2].from = 2),
    s => (s.tasks[0].from = 1),
    s => (s.tasks[2].plan.input.cols = 319),
    s => (s.tasks[1].plan = s.tasks[0].plan),
    s => (s.tasks[1].plan.action = { kind: 'series' }),
  ]) {
    const altered = structuredClone(suite)
    mutate(altered)
    assert.throws(() => unpack(toJSON(altered), ds))
  }
  assert.throws(() => mergeTasks(suite.tasks, [suite.tasks[0]]))
})
test('chained inspection uses the report artifact and the same calibrated values even without attachments', async () => {
  const { engine, ds } = await camera()
  const suite = unpack(sample('laser-steps'), ds)
  const full = await runGroup(engine, job(suite, 0, 1e7))
  const [prep, ok, over] = full.items
  assert.deepEqual(
    full.items.map(r => r.status),
    ['review', 'ok', 'over'],
  )
  assert.ok(Math.abs(ok.mean - 1.8) < 0.002)
  assert.ok(Math.abs(over.min - 2.15) < 0.002)
  assert.equal(over.source.frame, 1034)
  assert.equal(over.line, 33)
  assert.equal(over.over, 15)
  assert.equal(over.unit, 'mm')
  const { engine: reader } = await open([input('height.npz', prep.npz)])
  const separate = await evaluate(reader, suite.tasks[2].plan, 1e7)
  assert.equal(await separate.csv.text(), await over.csv.text())
  for (const bytes of [0, 1, 20000]) {
    const group = await runGroup(engine, job(suite, 0, bytes))
    assert.ok(!group.items[0].npz)
    assert.equal(group.items[2].min, over.min)
    assert.equal(group.items[2].source.frame, 1034)
  }
  assert.equal(engine.active, ds)
  const run = newRun(suite)
  run.groups.push(full)
  assert.match(await summaryCSV(run).text(), /source_task/)
  assert.match(reportHTML(run), /源帧 1034/)
  assert.ok(readHistory(run, historyText(run)))
  const other = structuredClone(run)
  other.suite.schema = collection
  assert.throws(() => readHistory(run, historyText(other)), /不同/)
  const report = unzipSync(new Uint8Array(await (await archive(run, undefined, () => {})).arrayBuffer()))
  const npz = Object.keys(report).find(name => name.endsWith('.npz'))
  assert.deepEqual(report[npz], new Uint8Array(await prep.npz.arrayBuffer()))
})
test('bad measurement parameters are isolated and cannot override acquisition scale', async () => {
  const { ds, engine } = await camera()
  const suite = unpack(sample('laser-steps'), ds)
  suite.tasks[1].plan.scale.column = 456
  let result = await runGroup(engine, job(suite))
  assert.equal(result.items[1].status, 'error')
  assert.match(result.items[1].note, /标定/)
  assert.equal(result.items[2].status, 'over')
  suite.tasks[1].plan.action.spec.pins = [-1, 3, 4, 5]
  result = await runGroup(engine, job(suite))
  assert.match(result.items[1].note, /列号/)
  suite.tasks[0].plan.action.spec.level = 255
  result = await runGroup(engine, job(suite))
  assert.ok(result.items.slice(1).every(r => r.status === 'error' && r.mean === undefined))
})
test('encoder alignment works in both directions and stalls have no fallback raster', async () => {
  const { ds, engine } = await feed()
  const suite = unpack(sample('feed-holes'), ds)
  for (const id of [0, 1]) {
    const r = await runGroup(engine, job(suite, id, 5e6))
    assert.deepEqual(
      r.items.map(v => v.status),
      ['over', 'ok', 'ok'],
    )
    assert.equal(r.items[1].mean, 8)
    assert.match(r.items[1].note, /160 行/)
    const [header, row] = (await r.items[2].csv.text())
      .trim()
      .split('\r\n')
      .map(v => v.split(','))
    const get = key => Number(row[header.indexOf(key)])
    assert.equal(get('source_scan_line'), 152)
    assert.equal(get('source_encoder'), 8501 + (id ? -760 : 760))
    assert.ok(Math.abs(get('travel_mm') - 7.6) < 1e-10)
  }
  const stalled = await runGroup(engine, job(suite, 2))
  assert.deepEqual(
    stalled.items.map(v => v.status),
    ['over', 'error', 'error'],
  )
  assert.match(stalled.items[1].note, /等距图/)
})
test('a PLY producer can feed unstructured point processing without losing vertex addresses', async () => {
  const { ds, engine } = await feed()
  const plan = JSON.parse(sample('encoder-cloud'))
  plan.action.spec.sampling.box = { left: 45, top: 110, right: 80, bottom: 154 }
  const args = { id: 0 }
  const file = await regenerate(engine, { args, plan }, () => {})
  const { ds: points } = await open([{ path: file.name, file }])
  const params = {
    ...defaults(false),
    direction: 'objects',
    link: 'space',
    radius: 0.18,
    rule: { metric: 'count', low: 1, high: 1 },
  }
  const next = makePlan(points, points.defaults, points.pathScale, {
    kind: 'processing',
    params,
    area: null,
  })
  const suite = suiteOf('test', [
    { name: 'acquire', plan },
    { from: 1, name: 'one', plan: next },
  ])
  const r = await runGroup(engine, job(unpack(toJSON(suite), ds)))
  assert.equal(r.items[1].status, 'ok')
  assert.equal(r.items[1].mean, 1)
  const { line, column, pulse, frame } = r.items[1].source
  assert.ok(line >= 110 && line < 154 && column >= 45 && column < 80)
  assert.equal(frame, 41)
  assert.equal(pulse, 8501 + 5 * line)
})

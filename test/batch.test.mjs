import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { Engine } from '../app/data.ts'
import { makePlan, readPlan } from '../app/plan.ts'
import { standard } from '../app/inspection.ts'
import { defaults } from '../app/processing.ts'
import { evaluateParts, checkedPartRule } from '../app/part-rule.ts'
import { runGroup, evaluate, execute } from '../app/batch.ts'
import { unpack, targetsFor, toJSON, tally, mergeTasks, decision, suiteOf } from '../app/suite.ts'
import {
  reportHTML,
  historyText,
  summaryCSV,
  readHistory,
  archive,
  change,
} from '../app/batch-output.ts'

const file = await readFile(new URL('../docs/plans/strip.lsw.json', import.meta.url), 'utf8')
async function strip() {
  const e = new Engine(),
    idx = await e.index([], false, false, false, true)
  const args = { id: 2 },
    ds = await e.open(args),
    suite = unpack(file, ds)
  const targets = scope => targetsFor(ds, idx, args, scope, new Set([1, 3]))
  const run = (scope, budget, pictures = false) =>
    execute(
      suite,
      targets(scope),
      job => runGroup(e, job),
      () => {},
      budget,
      pictures,
    )
  return { e, idx, ds, suite, targets, run }
}
test('standalone plans, combination names and schema validation remain independent', async () => {
  const { suite, ds } = await strip()
  const [raw] = suite.tasks
  assert.deepEqual(unpack(toJSON(raw.plan), ds).tasks[0].plan, raw.plan)
  assert.deepEqual(unpack(toJSON(suite), ds), suite)
  const double = mergeTasks(suite.tasks, [raw, raw])
  assert.equal(double[3].name, raw.name + ' 2')
  assert.equal(double[4].name, raw.name + ' 3')
  assert.throws(() => unpack(toJSON(suiteOf('test', [raw, raw])), ds), /重复/)
  assert.throws(() => unpack(toJSON(suiteOf('test', [])), ds), /32/)
  assert.throws(() => unpack(toJSON({ ...suite, name: '\t' }), ds), /名称/)
  assert.throws(() => unpack(toJSON({ ...suite, tasks: [null] }), ds), /名称/)
  assert.throws(() => unpack(toJSON({ ...suite, schema: 'other' }), ds))
  assert.throws(() => mergeTasks(double, Array(40).fill(raw)))
  const forged = structuredClone(suite)
  forged.tasks[0].plan.settings.offset = 1e40
  assert.throws(() => unpack(toJSON(forged), ds), /采集参数/)
})
test('three independent checks on four scans, per-frame mapping, point-of-interest and data isolation', async () => {
  const { run, ds, e, targets } = await strip()
  const result = await run('all')
  assert.deepEqual(tally(result), { ok: 2, over: 1, review: 1, skip: 0, info: 0, error: 0 })
  assert.equal(ds, e.active)
  const bad = result.groups[2].items
  assert.deepEqual(
    bad.map(r => r.over),
    [40, 0, 2],
  )
  assert.equal(bad[0].line, 180)
  assert.equal(bad[2].row, 68)
  assert.equal(bad[2].col, 90)
  assert.equal(bad[2].frame, 3)
  const gaps = result.groups[3].items
  assert.equal(gaps[1].line, 400)
  assert.equal(gaps[1].total - gaps[1].valid, 7)
  assert.equal(gaps[2].total - gaps[2].valid, 196)
  const frames = await run('frames', 0)
  assert.deepEqual(
    frames.groups.map(g => decision(g.items)),
    ['ok', 'over', 'over', 'ok', 'over', 'ok'],
  )
  assert.deepEqual(
    frames.groups.map(g => g.items[0].total),
    Array(6).fill(128),
  )
  assert.equal(frames.groups[2].items[2].line, 68)
  assert.equal(frames.groups[2].items[2].frame, 3)
  assert.equal(frames.groups[1].items[2].csv, undefined)
  assert.equal(frames.groups[1].items[2].detailSkipped, true)
  assert.deepEqual(
    targets('selection').map(g => g.args.id),
    [1, 3],
  )
})
test('pictures are opt-in, preserve verdicts and point to source columns without entering history', async () => {
  const { e, run, suite, targets } = await strip()
  const r = await run('all', 0, true)
  const html = reportHTML(r),
    history = historyText(r)
  assert.deepEqual(tally(r), { ok: 2, over: 1, review: 1, skip: 0, info: 0, error: 0 })
  assert.equal(html.match(/<article id="crop-/g).length, 4)
  assert.equal(html.match(/<img [^>]*src="data:image\/png;base64,/g).length, 8)
  assert.doesNotMatch(html, /<script|src="(?!data:image\/png;)/i)
  assert.match(html, /id="crop-3-1"/)
  assert.match(html, /href="#row-3-1"/)
  assert.doesNotMatch(history, /"photo"|"png"/)
  readHistory(r, history)
  const edges = r.groups[2].items[0]
  assert.deepEqual(edges.edgeColumns, [56.5, 224.5])
  assert.equal(edges.col, 141)
  assert.equal(r.groups[3].items[1].centerOnly, true)
  assert.equal(r.groups[2].items[2].photo.images[1].at, 68)
  const csv = await summaryCSV(r).text()
  assert.match(csv, /edge_a_column,edge_b_column,window_center_only/)
  assert.match(csv, /,180,141,56\.5,224\.5,,/)
  const single = await runGroup(e, { target: targets('all')[2], suite, bytes: 0, pictures: 1 })
  assert.equal(single.items[0].photo.images.length, 2)
  assert.equal(single.items[1].photo, undefined)
  assert.equal(single.items[2].photo, 'limit')
  assert.equal(single.items[2].status, 'over')
})
test('invalid group, invalid plan or peer self-comparison cannot suppress the next check', async () => {
  const { e, suite, targets } = await strip()
  const a = suite.tasks[2].plan.action
  a.spec.baseline = 'peer'
  a.spec.peer = { name: e.groups[0].name, dx: 0, dy: 0, radius: 0, reverse: false }
  suite.tasks[1].plan.input.cols = 400
  const result = await execute(
    suite,
    [{ name: 'broken', args: { id: 45 } }, ...targets('all')],
    job => runGroup(e, job),
    () => {},
    1000,
  )
  assert.deepEqual(
    result.groups[0].items.map(r => r.status),
    ['error', 'error', 'error'],
  )
  assert.deepEqual(
    result.groups[1].items.map(r => r.status),
    ['ok', 'error', 'skip'],
  )
  assert.equal(result.groups[3].items[0].status, 'over')
  assert.match(result.groups[2].items[1].note, /列数/)
  assert.equal(result.groups[1].items[0].detailSkipped, true)
  await assert.rejects(
    execute(
      suite,
      targets('all'),
      job => runGroup(e, job),
      () => {
        throw new DOMException('cancel', 'AbortError')
      },
    ),
    /cancel/,
  )
})
test('bounded ZIP, standalone report, CSV and baseline comparison survive special-character labels', async () => {
  const { run } = await strip()
  const r = await run('all')
  const name = '<img src=x onerror=alert(1)>'
  r.suite.tasks[0].name = name
  r.groups[2].name = '=1+2'
  const text = historyText(r)
  assert.ok(!text.includes('"csv":'))
  const data = JSON.parse(text)
  data.groups[2].items[0].mean -= 2
  data.groups[2].items[0].status = 'ok'
  data.groups.reverse()
  data.suite.tasks[0].name = 'Translated display name'
  const old = readHistory(r, JSON.stringify(data))
  assert.equal(change(r.groups[2].items[0], old, 2, 0), '正常 → 超限 · Δ +2 mm')
  data.suite.tasks[0].plan.scale.z = 0.01
  assert.throws(() => readHistory(r, JSON.stringify(data)), /条件不同/)
  assert.throws(() => readHistory(r, 'invalid'), /无法解析/)
  const html = reportHTML(r, old)
  assert.ok(!/<script|<img/i.test(html))
  assert.ok(html.includes('&lt;img'))
  assert.ok(html.includes('Δ +2 mm'))
  const summary = await summaryCSV(r, old).text()
  assert.ok(summary.includes("'=1+2"))
  assert.equal(summary.trim().split('\n').length, 13)
  const files = unzipSync(new Uint8Array(await (await archive(r, old)).arrayBuffer()))
  assert.equal(strFromU8(files['report.html']), html)
  assert.equal(strFromU8(files['run.json']), text)
  assert.deepEqual(JSON.parse(strFromU8(files['suite.lsw.json'])), r.suite)
  assert.equal(Object.keys(files).filter(k => k.startsWith('details/')).length, 12)
  assert.equal(strFromU8(files['details/0003-01.csv']).trim().split('\n').length, 769)
})
test('point count, nearest spacing, size limits and incomplete sampling use the same rule in plans and reports', async () => {
  const e = new Engine()
  await e.index([], false, false, true)
  const ds = await e.open({ id: 0 })
  const calculate = async (metric, low, high) => {
    const plan = makePlan(
      ds,
      ds.defaults,
      {},
      { kind: 'processing', area: null, params: { ...defaults(false), rule: { metric, low, high } } },
    )
    assert.deepEqual(readPlan(toJSON(plan), ds), plan)
    return evaluate(e, plan, 1e6)
  }
  const count = await calculate('count', 4, 4)
  assert.equal(count.mean, 4)
  assert.equal(count.unit, '个')
  assert.equal(count.status, 'ok')
  const outside = await calculate('length', 1, 5)
  assert.equal(outside.over, 4)
  assert.equal(outside.status, 'over')
  assert.match(await outside.csv.text(), /outside_limit/)
  const spacing = await calculate('spacing', 33, 35)
  assert.equal(spacing.status, 'ok')
  for (const rule of [
    { metric: 'count', low: 0.1, high: 4 },
    { metric: 'length', low: 1, high: 0 },
    { metric: 'span', low: null, high: null },
    { metric: 'height', low: -1, high: 1 },
  ])
    assert.throws(() => checkedPartRule(rule, true))
  const result = {
    parts: [],
    axes: { unit: 'mm' },
    settings: { direction: 'objects' },
    omitted: 0,
    rule: { metric: 'count', low: 0, high: 0 },
  }
  assert.equal(evaluateParts(result, 1).verdict, '正常')
  assert.equal(evaluateParts(result, 2).verdict, '需复核')
  assert.equal(
    evaluateParts({ ...result, rule: { metric: 'length', low: 0, high: 50 } }, 1).verdict,
    '需复核',
  )
})
test('legacy capture checks produce detailed CSVs through the same group runner', async () => {
  const { e, ds } = await strip()
  const plan = makePlan(ds, ds.defaults, {}, { kind: 'inspection', criteria: standard })
  const r = await evaluate(e, plan, 1e6)
  assert.equal(r.metric, '采集检查')
  assert.ok((await r.csv.text()).startsWith('type,channel,'))
})

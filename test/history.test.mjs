import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  historyText,
  historical,
  historyCSV,
  loadHistory,
  readHistory,
  snapshots,
} from '../app/history.ts'
import { historySpark } from '../app/spark.ts'
import { reportHTML, summaryCSV } from '../app/batch-output.ts'
import { newRun, unpack } from '../app/suite.ts'

const suite = unpack(await readFile(new URL('../docs/plans/strip.lsw.json', import.meta.url), 'utf8'))
suite.tasks = suite.tasks.slice(0, 1)
const fixture = (n, mean = 14, status = 'ok', unit = 'mm') => {
  const r = newRun(structuredClone(suite))
  r.time = new Date(Date.UTC(2023, 2, n)).toISOString()
  r.groups = ['A', 'B'].map((name, id) => ({
    name,
    args: { id },
    items: [{ status, unit, mean: mean + id, note: '', total: 100 * n, valid: 100 * n }],
  }))
  return r
}
const load = (run, records) => loadHistory(run, records, async v => historyText(v))

test('history sorts run means, leaves missing values blank and calculates sample SD without current data', async () => {
  const current = fixture(20)
  const absent = fixture(2)
  absent.groups.shift()
  const middle = fixture(4, 10, 'info')
  middle.groups.reverse()
  middle.suite.tasks[0].name = 'Translated'
  const old = await load(current, [
    fixture(5, 12, 'over'),
    fixture(1, 8),
    fixture(3, 99, 'review'),
    middle,
    absent,
  ])
  assert.equal(old.time, fixture(5).time)
  assert.deepEqual(
    snapshots(old).map(s => s.time),
    [1, 2, 3, 4, 5].map(n => fixture(n).time),
  )
  const stats = historical(old, 0, 0, current.groups[0].items[0])
  assert.deepEqual(stats, {
    n: 3,
    min: 8,
    mean: 10,
    max: 12,
    sd: 2,
    range: 4,
    delta: 4,
    series: [8, undefined, undefined, 10, 12, 14],
    unit: 'mm',
  })
  const svg = historySpark(stats)
  assert.equal(svg.match(/M\d/g).length, 2)
  assert.equal(svg.match(/<circle /g).length, 4)
  assert.ok(!svg.includes('NaN'))
  const csv = await historyCSV(current, old).text()
  assert.match(csv, /history,1,A,.*0,unmatched\r/)
  assert.match(csv, /review,99,300,300,0,review\r/)
  assert.match(csv, /over,12,500,500,1,\r/)
  assert.match(csv, /current,1,A,.*0,current\r/)
  assert.equal(csv.trim().split('\r\n').length, 13)
  assert.match(await summaryCSV(current, old).text(), /,5,3,8,10,12,4,2,4\r/)
  assert.match(reportHTML(current, old), /3 \/ 5/)
})
test('invalid and single usable runs cannot imply zero variability', async () => {
  const current = fixture(9, 66, 'review')
  const prior = await load(current, [fixture(1, 33, 'error'), fixture(3, 99, 'skip')])
  const one = await load(current, [fixture(1, 33, 'error'), fixture(3, 12, 'over')])
  const none = historical(prior, 0, 0, current.groups[0].items[0])
  assert.equal(none.n, 0)
  assert.equal(none.mean, undefined)
  assert.equal(none.range, undefined)
  assert.equal(historySpark(none), '—')
  const stats = historical(one, 0, 0, current.groups[0].items[0])
  assert.equal(stats.n, 1)
  assert.equal(stats.sd, undefined)
  assert.equal(stats.range, undefined)
  assert.equal(stats.delta, undefined)
  assert.equal(stats.series.at(-1), undefined)
  assert.equal(historical(prior, 1, 0, { status: 'ok', mean: 77 }).delta, undefined)
})
test('history rejects duplicate instants, mismatched conditions, ill-typed units and incomparable reports atomically', async () => {
  const current = fixture(7)
  const same = fixture(1)
  same.time = '2023-03-01T08:00:00+08:00'
  await assert.rejects(load(current, [fixture(1), same]), /重复/)
  await assert.rejects(load(current, [fixture(1), fixture(7)]), /早于/)
  await assert.rejects(load(current, [fixture(8), fixture(1)]), /早于/)
  await assert.rejects(load(current, Array(33).fill(fixture(1))), /32/)
  await assert.rejects(load(current, [fixture(2), fixture(3, 80, 'ok', 'px')]), /单位/)
  await assert.rejects(load(current, [fixture(2, 55, 'ok', 42)]), /无效/)
  const changed = fixture(2)
  changed.suite.tasks[0].plan.scale.z = 999
  await assert.rejects(load(current, [fixture(1), changed]), /条件不同/)
  const doubled = fixture(2)
  doubled.groups[0].name = 'B'
  assert.throws(() => readHistory(current, historyText(doubled)), /唯一/)
  const solo = await load(current, [current])
  assert.equal(solo.earlier, undefined)
  assert.equal(historical(solo, 0, 0, current.groups[0].items[0]), undefined)
  assert.doesNotMatch(await summaryCSV(current, solo).text(), /history_sample_sd/)
})

test('single-group matching retains the differing original identifier in a safely quoted CSV', async () => {
  const work = fixture(4)
  work.groups = work.groups.slice(0, 1)
  const past = fixture(3)
  past.groups = past.groups.slice(1)
  past.groups[0].name = '=Source'
  const old = await load(work, [past, fixture(2)])
  assert.equal(old.singleSource, '=Source')
  assert.match(reportHTML(work, old), /单组名称不同/)
  assert.match(await historyCSV(work, old).text(), /history,1,A,'=Source,1,/)
})

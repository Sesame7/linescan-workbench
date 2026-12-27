import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { seamSuite, seamSample } from '../scripts/seam-sample.mjs'
import { Engine } from '../app/data.ts'
import { defaults } from '../app/processing.ts'
import { evaluate, runGroup } from '../app/batch.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf } from '../app/suite.ts'

const job = (suite, id = 0) => ({ suite, bytes: 1e7, target: { args: { id }, name: 'piece' } })
async function compare(engine, tasks, items) {
  for (const [i, r] of items.entries()) {
    const single = await evaluate(engine, tasks[i].plan, 1e7)
    assert.deepEqual({ ...r, csv: null }, { ...single, csv: null })
    assert.equal(await r.csv.text(), await single.csv.text())
  }
}
test('adjacent bead metrics span one pass, each rule still yields its own evidence', async () => {
  const { ds, engine } = await open([input('weld.zip', zipSync(seamSample(), { level: 1 }))], 1)
  const suite = seamSuite(ds)
  let reads = 0
  const counted = {
    select: async args => {
      const reader = await engine.select(args)
      const layer = reader.layer.bind(reader)
      reader.layer = (...args) => {
        reads++
        return layer(...args)
      }
      return reader
    },
  }
  const { items } = await runGroup(counted, job(suite, 1))
  assert.equal(reads, 4)
  await compare(engine, suite.tasks, items)
  const standard = await runGroup(counted, job(suite))
  assert.equal(reads, 8)
  assert.ok(standard.items.every(r => r.status === 'ok'))
  const changed = structuredClone(suite)
  changed.tasks[1].plan.scale.z = 1.1
  changed.tasks[2].plan.settings.ceiling = 1.7
  changed.tasks[3].plan.action.spec.seam.level = 0.4
  changed.tasks[4].plan.action.rule.minValid = 100
  reads = 0
  const altered = await runGroup(counted, job(changed, 1))
  assert.equal(reads, 20)
  await compare(engine, changed.tasks, altered.items)
})
test('adjacent part measurements share only geometry, not limits or results', async () => {
  const engine = new Engine()
  await engine.index([], false, false, true)
  const ds = await engine.open({ id: 0 })
  const tasks = [
    ['count', 4, 4],
    ['length', 1, 5],
    ['spacing', 33, 35],
    ['width', 0, 80],
  ].map(([metric, low, high]) => ({
    name: metric,
    plan: makePlan(
      ds,
      ds.defaults,
      {},
      { kind: 'processing', area: null, params: { ...defaults(false), rule: { metric, low, high } } },
    ),
  }))
  tasks.push({
    name: 'No limits',
    plan: makePlan(ds, ds.defaults, {}, { kind: 'processing', area: null, params: defaults(false) }),
  })
  tasks.push({
    name: 'New plane tolerance',
    plan: makePlan(
      ds,
      ds.defaults,
      {},
      { kind: 'processing', area: null, params: { ...defaults(false), tolerance: 0.2 } },
    ),
  })
  const progress = new Set()
  const { items } = await runGroup(engine, job(suiteOf('fixture', tasks)), v => {
    if (!Number.isInteger(v)) progress.add(Math.floor(v))
  })
  assert.deepEqual([...progress], [0, 5])
  assert.deepEqual(
    items.map(i => i.status),
    ['ok', 'over', 'ok', 'ok', 'info', 'info'],
  )
  await compare(engine, tasks, items)
})

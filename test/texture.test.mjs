import test from 'node:test'
import assert from 'node:assert/strict'
import { open, input, pgm } from './helpers.mjs'
import { train } from '../app/training.ts'
import { inspectSurface, surfaceStatus } from '../app/surface.ts'
import { checkedModel, descriptor, predict, scoreOf } from '../app/texture.ts'
import { readPlan } from '../app/plan.ts'
import { surfaceCSV } from '../app/surface-output.ts'
import { textureSample } from '../scripts/texture-sample.mjs'

const pairs = (name, img, mask) => [input(name + '.pgm', img), input(name + '_mask.pgm', mask)]
const scratch = pgm(64, 64, (x, y) => (y > 22 && y < 27 && x > 8 && x < 50 ? 45 : 155 + (x % 4)))
const positive = pgm(64, 64, (x, y) => (y > 22 && y < 27 && x > 8 && x < 50 ? 255 : 0))
const clean = pgm(64, 64, x => 155 + (x % 4))
const empty = pgm(64, 64, () => 0)
const encoded = () => open([...pairs('pos', scratch, positive), ...pairs('untouched', clean, empty)])
test('learned scores are reproducible, portable, mask-free at inference and separate identical training files', async () => {
  const { engine, ds } = await encoded()
  const { plan } = await train(engine, [1, 0])
  assert.deepEqual((await train(engine, [0, 1])).plan, plan)
  assert.equal(plan.schema, 'linescan-workbench/plan-3')
  assert.equal(plan.unit, '分')
  assert.equal(plan.action.spec.model.foreground, 164)
  const json = JSON.stringify(plan)
  assert.doesNotMatch(json, /untouched|\.pgm|_mask/)
  assert.equal(engine.active, ds)
  const apply = async engine => {
    const d = engine.active
    const spec = readPlan(json, d).action.spec
    const job = { settings: d.defaults, spec, scale: {} }
    const s = await inspectSurface(engine, job)
    const csv = await surfaceCSV(d, job, s).text()
    assert.match(csv, /training_image,training_sources,trees/)
    assert.equal(surfaceStatus(s).rejected, false)
    return s
  }
  const a = await apply(engine)
  assert.equal(a.overlap.hit, 164)
  assert.equal(a.seenTraining, true)
  assert.equal(surfaceStatus(a).title, '有候选')
  const b = await apply((await open(pairs('relocated', scratch, empty))).engine)
  assert.deepEqual(b.delta, a.delta)
  assert.equal(b.overlap.extra, 164)
  assert.equal(b.seenTraining, true)
  const c = await apply((await open([input('alone.pgm', scratch)])).engine)
  assert.equal(c.seenTraining, true)
  assert.equal(c.overlap, undefined)
  assert.deepEqual(c.delta, b.delta)
  const d = await apply(await engine.select({ id: 1 }))
  assert.equal(surfaceStatus(d).title, '未见候选')
})
test('input identities, required labels, limits, incompatible data and cancellation are checked', async () => {
  const { engine } = await open([
    ...pairs('a', scratch, positive),
    ...pairs('b', scratch, positive),
    ...pairs('c', scratch, empty),
    ...pairs('d', clean, empty),
    ...pairs('e', pgm(63, 64), empty),
    ...pairs('f', pgm(64, 64), pgm(2, 2)),
    ...pairs(
      'g',
      pgm(64, 64, x => x),
      empty,
    ),
  ])
  const { duplicates, log, plan } = await train(engine, [0, 1, 3])
  assert.equal(duplicates, 1)
  assert.match(await log.text(), /b\.pgm[^\n]+a\.pgm/)
  assert.equal(plan.action.spec.model.sources.length, 2)
  await assert.rejects(train(engine, [1, 1]), /配对/)
  await assert.rejects(train(engine, [0, 1]), /去重后/)
  await assert.rejects(train(engine, [0, 2, 3]), /c\.pgm.*a\.pgm.*标注冲突/)
  await assert.rejects(train(engine, [0, 4]), /列数/)
  await assert.rejects(train(engine, [0, 5]), /尺寸/)
  await assert.rejects(train(engine, [3, 6]), /前景/)
  await assert.rejects(train(engine, [0]), /2 至/)
  await assert.rejects(
    train(engine, [0, 3], () => {
      throw new Error('cancel')
    }),
    /cancel/,
  )
})
test('frozen descriptor, integer tree traversal, and strict data-only schema', async () => {
  const { engine, ds } = await encoded()
  const { plan } = await train(engine, [0, 1])
  const m = plan.action.spec.model
  const a = {
    width: 4,
    height: 2,
    valid: 8,
    data: Float64Array.of(123, 112, 220, 150, 55, 200, 240, 199),
  }
  const at = descriptor(a, 255)
  const copy = a.data.map((v, i) => scoreOf(at(i), m))
  await predict(a, m, async () => {})
  assert.deepEqual(a.data, copy)
  assert.throws(() => descriptor({ ...a, valid: 4 }, 255), /完整图像/)
  for (const props of [
    { white: 4095 },
    { trees: [] },
    { trees: [[0, 0, 0, 3, 2, 1]] },
    { trees: [[0, 0, 0, 1, 1, -1, 4100]] },
    { trees: [[9999, 1, 1, 1, 0, 0, 0]] },
    { trees: new Array(65).fill(m.trees[0]) },
    { sources: [m.sources[0], m.sources[0]] },
    { sources: ['<script>'] },
    { initial: 1e100 },
    { foreground: 0 },
  ])
    assert.throws(() => checkedModel(ds, { ...m, ...props }))
  for (const bad of [{ model: null }, { tolerance: 101 }, { tolerance: null }, { sign: 'negative' }]) {
    const x = structuredClone(plan)
    Object.assign(x.action.spec, bad)
    assert.throws(() => readPlan(JSON.stringify(x), ds), /像素模型/)
  }
})
test('simulated holdout adapts to unequal image lengths while preserving all labels for independent scores', async () => {
  const { engine } = await open(Object.entries(textureSample()).map(([p, a]) => input(p, a)))
  const { plan } = await train(engine, [0, 1, 2, 3, 4, 5, 6, 7])
  for (const id of [8, 9, 10, 11]) {
    const e = await engine.select({ id })
    const spec = readPlan(JSON.stringify(plan), e.active).action.spec
    const result = await inspectSurface(e, { spec, settings: e.active.defaults, scale: {} })
    assert.equal(result.seenTraining, false)
    assert.equal(result.total, e.active.rows * 320)
    if (id % 2) assert.equal(result.count, 0)
    else assert.ok(result.overlap.iou > 0.93)
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { input, pgm, open } from './helpers.mjs'
import { groupLabel } from '../app/model.ts'
import { makePlan } from '../app/plan.ts'
import { defaultSurface } from '../app/surface.ts'
import { suiteOf, newRun, targetsFor, execute } from '../app/suite.ts'
import { imageResult, scorePixels } from '../app/scores.ts'
import { runGroup } from '../app/batch.ts'
import { historyText, reportHTML, summaryCSV, archive } from '../app/batch-output.ts'
import { evaluateBatch, evaluationCSV } from '../app/mask-report.ts'
const spec = {
  ...defaultSurface(),
  channel: 'image',
  tolerance: 5,
  box: { left: 0, top: 0, right: 20, bottom: 10 },
}
const field = pgm(20, 10, (x, y) => (x < 10 && y === 2 ? 80 : 200))
const empty = pgm(20, 10, () => 0)
const foreground = pgm(20, 10, (x, y) => (x >= 2 && x < 12 && y === 2 ? 255 : 0))
test('relative names for repeated images work in reference plans, histories and reports', async () => {
  const files = [
    ['A', field, foreground],
    ['B', field, empty],
    ['C', empty, foreground],
    ['D', empty, empty],
    ['E', field, pgm(5, 4)],
    ['F', field, null],
  ].flatMap(([name, data, mask]) => [
    input('collection/' + name + '/img.pgm', data),
    ...(mask ? [input('collection/' + name + '/img_mask.pgm', mask)] : []),
  ])
  const { engine, ds, index, settings } = await open(files)
  const targets = targetsFor(ds, index, { id: 0 }, 'all', new Set())
  assert.deepEqual(
    targets.map(t => t.name),
    ['A', 'B', 'C', 'D', 'E', 'F'].map(n => n + ' · img.pgm'),
  )
  assert.equal(groupLabel(ds), 'A · img.pgm')
  const plan = makePlan(ds, settings, {}, { kind: 'surface', spec })
  const peerPlan = makePlan(
    ds,
    settings,
    {},
    {
      kind: 'surface',
      spec: {
        ...spec,
        baseline: 'peer',
        peer: { name: targets[1].name, dx: 0, dy: 0, radius: 0, reverse: false },
      },
    },
  )
  const suite = suiteOf('quality', [
    { name: 'test', plan },
    { name: 'peer', plan: peerPlan },
  ])
  const run = await execute(
    suite,
    targets,
    job => runGroup(engine, job),
    () => {},
    0,
  )
  assert.equal(run.groups[1].items[1].status, 'skip')
  assert.equal(run.groups[0].items[1].status, 'ok')
  const [first, second] = evaluateBatch(run)
  assert.equal(first.paired, 4)
  assert.equal(first.errors, 1)
  assert.equal(first.omitted, 2)
  assert.equal(first.predicted, 2)
  assert.equal(second.paired, 3)
  assert.deepEqual(first.images, { matched: 1, unmatched: 1, alarm: 1, empty: 1, unscored: 0 })
  assert.deepEqual(first.pixels, {
    hit: 8,
    extra: 12,
    missed: 12,
    clear: 768,
    unknown: 0,
    unknownTarget: 0,
  })
  assert.deepEqual(scorePixels(first.pixels), { precision: 0.4, recall: 0.4, iou: 0.25 })
  const data = JSON.parse(historyText(run))
  assert.equal('map' in data.groups[0].items[0].score, false)
  assert.deepEqual(evaluateBatch(data), evaluateBatch(run))
  const csv = await summaryCSV(run).text()
  assert.match(csv, /mask_result,hit_pixels/)
  assert.match(csv, /matched,8,2,2,188,0,0,0.8,0.8,/)
  assert.match(csv, /alarm,0,10,0/)
  assert.match(csv, /unmatched,0,0,10/)
  assert.match(csv, /尺寸不符/)
  const audit = await evaluationCSV(run).text()
  assert.match(audit, /test,4,2,1,2,1,1,1,1,0,8,12,12,768,0,0,0.4,0.4,0.25/)
  assert.match(reportHTML(run), /参考掩膜核对/)
  const zip = unzipSync(new Uint8Array(await (await archive(run)).arrayBuffer()))
  assert.equal(new TextDecoder().decode(zip['evaluation.csv']), audit)
  const noScores = newRun(suite)
  assert.equal(evaluationCSV(noScores), undefined)
  assert.doesNotMatch(reportHTML(noScores), /参考掩膜核对/)
  assert.doesNotMatch(await summaryCSV(noScores).text(), /mask_result/)
})
test('missing all valid foreground is distinct from a correct negative, no intersection counts as a missed image', () => {
  const unknown = { hit: 0, missed: 0, clear: 9, unknown: 2, unknownTarget: 1, extra: 0 }
  assert.equal(imageResult(unknown), 'unscored')
  assert.equal(imageResult({ ...unknown, clear: 0, unknownTarget: 0 }), 'unscored')
  assert.equal(imageResult({ ...unknown, missed: 2, extra: 3 }), 'unmatched')
  assert.equal(imageResult({ ...unknown, unknownTarget: 0 }), 'empty')
  assert.equal(imageResult(undefined), undefined)
})

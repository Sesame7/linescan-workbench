/** Optional offline regression against an existing CLI run. No dataset is distributed.
 * See docs/masks.md for the exact original archive and commands. */
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { evaluateBatch } from '../app/mask-report.ts'
import { scorePixels } from '../app/scores.ts'
const data = JSON.parse(await readFile(process.argv[2] ?? 'work/ksdd/run.json', 'utf8'))
const recipe = JSON.parse(
  await readFile(new URL('../docs/plans/transverse.lsw.json', import.meta.url), 'utf8'),
)
assert.deepEqual(
  data.suite.tasks.map(t => t.plan.action),
  recipe.tasks.map(t => t.plan.action),
)
assert.equal(data.groups.length, 399)
assert.equal(new Set(data.groups.map(g => g.name)).size, 399)
function folder(g) {
  const match = /^kos(\d{2}) · Part[0-7]\.jpg$/.exec(g.name)
  assert.ok(match, g.name)
  return Number(match[1])
}
function verify(label, filter, size, expected) {
  const groups = data.groups.filter(g => filter(folder(g)))
  assert.equal(groups.length, size)
  const totals = evaluateBatch({ ...data, groups })
  assert.equal(totals.length, expected.length)
  const fmt = n => (100 * n).toFixed(2) + '%'
  for (const [j, t] of totals.entries()) {
    const { paired, images: i, pixels: p, errors, name } = t
    assert.equal(paired, size)
    assert.equal(errors, 0)
    assert.equal(p.unknownTarget, 0)
    assert.equal(i.unscored, 0)
    assert.deepEqual([i.matched, i.unmatched, i.alarm, i.empty, p.hit, p.extra, p.missed], expected[j])
    const { precision, recall, iou } = scorePixels(p)
    console.log(
      label,
      size,
      name,
      'hit',
      i.matched,
      'miss',
      i.unmatched,
      'false alarm',
      i.alarm,
      'P/R/IoU',
      fmt(precision),
      fmt(recall),
      fmt(iou),
    )
  }
}
verify('development', i => i <= 30 && i !== 26, 231, [
  [20, 9, 51, 151, 9491, 13197, 69212],
  [28, 1, 6, 196, 59748, 34232, 18955],
  [22, 7, 2, 200, 48437, 15194, 30266],
])
verify('holdout', i => i > 30 && i !== 34, 152, [
  [13, 8, 30, 101, 6585, 12486, 78063],
  [17, 4, 3, 128, 45019, 10932, 39629],
  [17, 4, 1, 130, 39090, 5345, 45558],
])
verify('sensitivity', i => i > 30 && i !== 34 && i !== 39, 144, [
  [12, 7, 28, 97, 6507, 12080, 71375],
  [16, 3, 3, 122, 43060, 10880, 34822],
  [16, 3, 1, 124, 37746, 5309, 40136],
])
verify('full', () => true, 399, [
  [35, 17, 90, 257, 16170, 26549, 151875],
  [47, 5, 9, 338, 107605, 45886, 60440],
  [41, 11, 3, 344, 90231, 21146, 77814],
])

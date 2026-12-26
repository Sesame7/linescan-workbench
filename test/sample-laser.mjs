/** Optional check against the complete Zenodo v1 archive, never bundled. */
import { openAsBlob } from 'node:fs'
import assert from 'node:assert/strict'
import { zipIndex } from '../app/zip.ts'
import { Engine } from '../app/data.ts'
import { defaultLaser, traceLaser } from '../app/laser.ts'
const files = await zipIndex(await openAsBlob('data/external/billet-v1.zip'))
const roi = { left: 570, right: 1070, top: 350, bottom: 780 }
for (const [path, n, valid] of [
  ['calibration/rotation', 11, 5500],
  ['calibration/translation', 51, 15960],
  ['case study/straight/rotation', 7, 3397],
  ['case study/not straight/rotation', 7, 3405],
]) {
  const e = new Engine()
  // These suffixes encode different camera exposures, not an R/X pair.
  // Use dense filenames in memory so motor readings aren't mistaken for frame IDs.
  const records = files
    .filter(f => f.path.includes('/' + path + '/') && f.path.endsWith('.bmp'))
    .sort((a, b) => a.path.localeCompare(b.path))
  assert.equal(records.length, n)
  const input = []
  for (const [id, record] of records.entries())
    input.push({ file: new Blob([await record.read()]), path: 'line' + id + '.bmp' })
  await e.index(input)
  const ds = await e.open({ id: 0 })
  const r = await traceLaser(e, { spec: { ...defaultLaser(ds), roi }, settings: ds.defaults })
  assert.equal(r.total, 500 * n)
  assert.equal(r.valid, valid)
  assert.equal(r.review, n)
  if (path === 'calibration/rotation') {
    const angles = r.frames.map(f => f.angle)
    for (let i = 1; i < n; i++) assert.ok(Math.abs(angles[i] - angles[i - 1] + 2) < 0.15)
    assert.ok(r.frames.every(f => f.saturated > 300))
  }
  if (path === 'calibration/translation') assert.ok(r.frames.every(f => f.valid < 350))
  console.log(path, r.valid, r.total, 'review', r.review, 'saturated', r.saturated)
}

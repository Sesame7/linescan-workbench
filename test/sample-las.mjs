// Optional check for the original, unmodified RAILDATA.laz described in docs/viewer.md.
// Oracle produced with laspy 2.7.0 + lazrs, iterating in acquisition order:
//   xyz.update(np.column_stack([cloud.x, cloud.y, cloud.z]).astype('<f8').tobytes())
//   intensity.update(np.asarray(cloud.intensity, dtype='<u2').tobytes())
import { createHash } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { endianness } from 'node:os'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
assert.equal(endianness(), 'LE')
const e = new Engine()
const file = await openAsBlob(process.argv[2] ?? 'data/external/RAILDATA.laz')
const index = await e.index([{ file, path: 'rail.laz' }])
const xyz = createHash('sha256'),
  intensity = createHash('sha256')
let loaded = 0
for (const g of index.groups) {
  const ds = await e.open({ id: g.id })
  assert.equal(ds.pointOffset, loaded)
  assert.equal(e.points.intensity.length, ds.totalPoints)
  loaded += ds.totalPoints
  xyz.update(e.points.xyz)
  intensity.update(e.points.intensity)
}
assert.equal(loaded, 42895117)
assert.equal(xyz.digest('hex'), '147d31128a7822f685bf9b3b08480f807972bf349c08c3a1e8d6adef14b0a912')
assert.equal(intensity.digest('hex'), 'e385f3012f54641857d315bc6701274127de6dffe8c8f52b52060200b0c0bd13')
console.log(
  index.groups.length,
  'LAZ segments and',
  loaded,
  'XYZ and intensity readings agree with laspy',
)

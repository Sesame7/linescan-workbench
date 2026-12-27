/** Optional, local stress test. Load two independent copies of an original
 * LAZ page, rotate/translate only the in-memory array, never write point data. */
import { openAsBlob } from 'node:fs'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { groupLabel } from '../app/model.ts'
import { measured } from '../app/point-pair.ts'
import { register, registrationStatus } from '../app/registration.ts'
const file = await openAsBlob(process.argv[2] ?? 'data/external/RAILDATA.laz')
const engine = new Engine()
const index = await engine.index(['a.laz', 'b.laz'].map(path => ({ path, file })))
const page = Number(process.argv[3] ?? 0)
const half = index.groups.length / 2
assert.ok(Number.isInteger(half) && page >= 0 && page < half)
const ds = await engine.open({ id: index.groups[page].id })
const reference = groupLabel(index.groups[page + half])
const raw = engine.points
const { digest } = await measured(raw, reference)
const xyz = new Float64Array(raw.xyz.length)
const c = Math.cos(0.78),
  s = Math.sin(0.78)
for (let i = 0; i < xyz.length; i += 3) {
  const x = raw.xyz[i],
    y = raw.xyz[i + 1]
  xyz[i] = c * x - s * y + 230
  xyz[i + 1] = s * x + c * y - 17
  xyz[i + 2] = raw.xyz[i + 2] + 72
}
engine.points = { ...raw, xyz }
console.time('registration')
let step = 0
const spec = { method: 'auto', keep: 80, minCoverage: 100, tolerance: 1e-6, reference, digest }
const result = await register(engine, { scale: {}, spec }, n => {
  if (n >= step + 10) {
    step = n
    console.log(step + '%')
  }
})
console.timeEnd('registration')
const { status, coverage, error } = registrationStatus(result)
console.log(status, coverage, error)
for (const d of [result.current, result.reference]) {
  console.log(d.count, d.rms, d.max, d.view.ids.length)
  assert.equal(d.count, ds.totalPoints)
  assert.ok(d.view.ids.length <= 180000)
  assert.ok(d.view.ids.includes(d.worst.id))
  assert.ok(d.worst.id >= (ds.pointOffset ?? 0))
  assert.ok(d.max < 1e-6)
}
assert.equal(coverage, 100)
assert.equal(status, 'ok')

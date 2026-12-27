import test from 'node:test'
import assert from 'node:assert/strict'
import { fitRigid, inverse, mapped, matrix, seeds, unchanged } from '../app/rigid.ts'
import { registerICP } from '../app/icp.ts'
import { Neighborhood } from '../app/neighbors.ts'
import { input, open } from './helpers.mjs'
import { fixturePoints, cloudSample } from '../scripts/cloud-sample.mjs'
import { makePlan, readPlan } from '../app/plan.ts'
import { readPair, measured, previewPair, checkedRegister } from '../app/point-pair.ts'
import { register, registrationStatus } from '../app/registration.ts'
import { colorLimit, differenceFile, registrationCSV } from '../app/registration-output.ts'
import { ply } from '../app/points.ts'
import { runGroup } from '../app/batch.ts'
import { suiteOf } from '../app/suite.ts'

const near = (v, w, tol = 1e-9) => assert.ok(Math.abs(v - w) <= tol, v + ' vs ' + w)
function checkRotation({ rotation: [x, y, z, a, b, c, d, e, f] }) {
  near(x * (b * f - c * e) - y * (a * f - c * d) + z * (a * e - b * d), 1)
  near(x * x + y * y + z * z, 1)
  near(x * a + y * b + z * c, 0)
}
test('exact nearest neighbor queries match exhaustive distances for duplicate points, outside and planar probes', async () => {
  let state = 9000
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  for (const n of [1, 2, 31, 32, 33, 63, 64, 65, 130, 1023, 4079, 4096, 9001]) {
    const a = Float64Array.from({ length: n * 3 }, (_, i) =>
      i % 3 === 2 && n % 2 === 0 ? 3 : Math.round(random() * 23),
    )
    const t = await Neighborhood.build(a, 3, undefined, undefined, true)
    for (let k = 0; k < 80; k++) {
      const x = random() * 27,
        y = random() * 23,
        z = k % 2 ? random() * 25 : 1e4
      const d = i => (a[3 * i] - x) ** 2 + (a[3 * i + 1] - y) ** 2 + (a[3 * i + 2] - z) ** 2
      let min = Infinity
      for (let i = 0; i < n; i++) min = Math.min(min, d(i))
      assert.equal(d(t.closest(x, y, z)), min)
      assert.equal(t.squared, min)
    }
  }
})
test('orthogonal least squares recovers positive rotations at large origins, including a half turn', () => {
  const a = Float64Array.from([2, 3, 6, 11, 1, 3, 6, 2, 19, 5, 6, 2, 9, 9, 9], v => v + 8e8)
  const b = a.map((v, i) => (i % 3 === 2 ? v * 1 + 10 : -v + 1e9))
  const t = fitRigid(a, b)
  checkRotation(t)
  for (const r of seeds(a, b).list) checkRotation(r)
  const m = matrix(t)
  for (let i = 0; i < a.length; i += 3) {
    const q = mapped(t, a, i)
    for (let k = 0; k < 3; k++) {
      near(q[k], b[i + k], 3e-7)
      near(mapped(inverse(t), q)[k], a[i + k], 3e-7)
      near(
        m[4 * k] * a[i] + m[4 * k + 1] * a[i + 1] + m[4 * k + 2] * a[i + 2] + m[4 * k + 3],
        q[k],
        3e-7,
      )
    }
  }
  const line = Float64Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2)
  assert.throws(() => fitRigid(line, line), /共线/)
  assert.throws(() => seeds(a, line), /共线/)
  const reflected = a.map((v, k) => (k % 3 === 1 ? -v : v))
  checkRotation(fitRigid(a, reflected))
})
test('ambiguous registrations require review even at zero fitted error', async () => {
  const a = Float64Array.from({ length: 1200 }, (_, i) =>
    i % 3 === 0 ? Math.floor(i / 3) % 20 : i % 3 === 1 ? Math.floor(i / 60) : 0,
  )
  const tree = await Neighborhood.build(a, 3)
  const r = await registerICP(a, a, tree, 80, async () => {})
  assert.equal(r.after, 0)
  assert.equal(r.ambiguous, true)
  const d = { count: 400, within: 400, omitted: 0 }
  assert.equal(
    registrationStatus({
      solution: r,
      spec: { tolerance: 1, minCoverage: 99 },
      current: d,
      reference: d,
    }).status,
    'review',
  )
})
const files = await cloudSample()
const scene = async () => {
  const { engine, index, ds } = await open(Object.entries(files).map(([p, x]) => input(p, x)))
  const { reference, current } = await previewPair(engine, 'B-master.ply')
  const spec = {
    method: 'auto',
    reference: reference.name,
    digest: reference.digest,
    keep: 80,
    tolerance: 0.2,
    minCoverage: 99.5,
  }
  return { engine, index, ds, spec, scale: { xyz: 1 }, current, reference }
}

test('bidirectional registration finds exactly the two changed patches, preserves IDs and the full transform', async () => {
  const { engine, ds, spec, scale } = await scene()
  const { added, missing } = fixturePoints()
  const plan = makePlan(ds, ds.defaults, scale, { kind: 'register', spec })
  assert.deepEqual(readPlan(JSON.stringify(plan), ds), plan)
  const r = await register(engine, { spec, scale })
  assert.equal(r.unit, 'mm')
  assert.equal(r.solution.ambiguous, false)
  assert.equal(r.solution.used, 9600)
  near(r.solution.after, 0, 1e-10)
  assert.equal(registrationStatus(r).status, 'over')
  near(registrationStatus(r).coverage, (38133 / 38666) * 100)
  for (const side of ['current', 'reference']) {
    const s = r[side]
    assert.equal(s.count, 38666)
    assert.equal(s.within, 38133)
    assert.ok(s.p95 < 1e-9)
    const points = s.view.ids.filter((_, i) => s.view.distance[i] > 0.2)
    assert.deepEqual(new Set(points), new Set([...added, ...missing]))
    const blob = await differenceFile(engine, {
      spec,
      scale,
      sourceDigest: r.sourceDigest,
      side,
      transform: r.solution.transform,
      limit: colorLimit(r),
    })
    const bytes = await blob.arrayBuffer()
    const start = Buffer.from(bytes).indexOf('end_header\n') + 11
    const out = ply(bytes)
    assert.deepEqual(out.xyz, s.view.xyz)
    const data = new DataView(bytes, start)
    const k = s.view.ids.indexOf(s.worst.id)
    assert.equal(data.getFloat64(k * 51 + 24, true), s.worst.id)
    assert.equal(data.getFloat64(k * 51 + 32, true), s.worst.match)
    assert.equal(data.getFloat64(k * 51 + 40, true), s.max)
    assert.equal(data.getUint8(k * 51 + 48), 253)
  }
  near(r.reference.max, 7)
  near(r.current.max, Math.sqrt(27.25))
  const csv = (await registrationCSV(r).text()).trim().split(/\r?\n/)
  assert.equal(csv.length, 3)
  assert.match(csv[1], /^current_to_reference/)
  assert.equal(csv[0].split(',').length, csv[1].split(',').length)
  const suite = suiteOf('fixture', [{ name: 'pair', plan }])
  const run = async id =>
    (await runGroup(engine, { suite, target: { name: String(id), args: { id } }, bytes: 10000 }))
      .items[0]
  assert.equal((await run(1)).status, 'skip')
  const repeat = await run(2)
  assert.equal(repeat.status, 'ok')
  assert.equal(repeat.over, 0)
  assert.equal(repeat.total, repeat.valid)
})

test('manual controls bind to both original ordered XYZ sets, and a common scale applies only to distances', async () => {
  const { engine, ds, spec, current, reference } = await scene()
  const { controls } = fixturePoints()
  const manual = {
    ...spec,
    method: 'anchors',
    sourceDigest: current.digest,
    anchors: controls.map(k => [k, k]),
    tolerance: 0.08,
    refine: true,
  }
  const plan = makePlan(ds, ds.defaults, { xyz: 0.1 }, { kind: 'register', spec: manual })
  const restored = readPlan(JSON.stringify(plan), ds)
  const job = { spec: restored.action.spec, scale: restored.scale }
  const result = await register(engine, job, undefined, false)
  near(result.reference.max, 0.7)
  assert.ok(result.controls.every(c => c.distance < 1e-10))
  assert.equal(result.controls.length, 4)
  assert.equal(result.reference.view, undefined)
  await assert.rejects(register(await engine.select({ id: 2 }), job), /对应点/)
  await assert.rejects(
    register(engine, { ...job, spec: { ...manual, digest: current.digest } }),
    /参考点云内容/,
  )
  await assert.rejects(
    register(engine, { ...job, spec: { ...spec, reference: current.name } }),
    /另一份/,
  )
  await assert.rejects(register(engine, { ...job, spec: { ...spec, reference: 'zz' } }), /唯一的参考/)
  await assert.rejects(
    register(engine, {
      ...job,
      spec: {
        ...manual,
        anchors: [
          [0, 0],
          [1, 1],
          [2, 2],
        ],
      },
    }),
    /共线/,
  )
  await assert.rejects(
    register(engine, {
      ...job,
      spec: {
        ...manual,
        anchors: [
          [0, 0],
          [1, 1],
          [2, 90000],
        ],
      },
    }),
    /找不到对应/,
  )
  for (const props of [
    {
      anchors: [
        [0, 1],
        [0, 2],
        [1, 0],
      ],
    },
    {
      anchors: [
        [0, 1],
        [2, 1],
        [1, 3],
      ],
    },
    { anchors: [] },
    { sourceDigest: null },
    { keep: 49 },
    { method: 'rigid' },
    { tolerance: 0 },
    { minCoverage: 101 },
    { digest: reference.name },
  ]) {
    assert.throws(() => checkedRegister(ds, { ...manual, ...props }))
  }
  assert.throws(
    () => makePlan(ds, { ...ds.defaults, floor: 0 }, {}, { kind: 'register', spec }),
    /显示筛选/,
  )
  await assert.rejects(
    register(engine, job, () => {
      throw new Error('cancel')
    }),
    /cancel/,
  )
  assert.deepEqual((await readPair(engine, spec.reference)).a.digest, current.digest)
})
test('fixed pose exposes missing reference points, independent indices, thresholds, and uncalibrated data', async () => {
  const points = [
    input('a.xyz', '0 0 0\n0 1 0\n1 1 0\n'),
    input('b.xyz', '0 0 0\n0 1 0\n1 1 0\n8 1 0\n'),
  ]
  const { engine } = await open(points)
  const { reference: r } = await previewPair(engine, 'b.xyz')
  const job = {
    spec: { reference: r.name, digest: r.digest, method: 'same', tolerance: 0.5, minCoverage: 90 },
    scale: {},
  }
  const result = await register(engine, job)
  assert.deepEqual(result.solution.transform, unchanged())
  assert.equal(result.unit, '原始单位')
  assert.equal(result.current.max, 0)
  assert.equal(result.reference.max, 7)
  assert.equal(result.reference.worst.match, 2)
  assert.equal(registrationStatus(result).status, 'over')
  assert.equal(registrationStatus(result).coverage, 75)
  job.spec.minCoverage = 75
  assert.equal(registrationStatus(await register(engine, job)).status, 'ok')
  job.spec.tolerance = null
  assert.equal(registrationStatus(await register(engine, job)).status, 'info')
})
test('inferred vertices are absent, smoothed coordinates revert to measurements, offset IDs survive', async () => {
  const p = {
    pointOffset: 9000000,
    kind: 'points',
    total: 4,
    rejected: 0,
    xyz: Float64Array.of(0, 0, 1, 1, 0, 3, 0, 1, 4, 1, 1, 4),
    mesh: { edits: { codes: Uint8Array.of(0, 1, 2, 0), raw: Float64Array.of(1, 5, NaN, 4) } },
  }
  const { xyz, sourceIds, omitted, pointOffset } = await measured(p, 'sample')
  assert.deepEqual([...xyz], [0, 0, 1, 1, 0, 5, 1, 1, 4])
  assert.deepEqual([...sourceIds], [0, 1, 3])
  assert.equal(omitted, 1)
  assert.equal(pointOffset, 9000000)
})

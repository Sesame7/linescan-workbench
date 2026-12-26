import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { fitStandards, errorsFor, outsideLimit, validateStandard } from '../app/standards.ts'
import { gridDistance } from '../app/dimensions.ts'
import { calibrationFile, readCalibration, newBook } from '../app/standard-file.ts'

const known = (span, mm, check = false) => ({ span, mm, check })
const close = (a, b, tol = 1e-10) => assert.ok(Math.abs(a - b) < tol, a + ' != ' + b)
test('orthogonal lengths identify independent grid scales and a held-out diagonal', () => {
  const rows = [
    known({ column: 200 }, 40),
    known({ pitch: 600 }, 60),
    known({ column: 150, pitch: 400 }, 50, true),
  ]
  const fit = fitStandards(rows)
  close(fit.column, 0.2)
  close(fit.pitch, 0.1)
  assert.equal(errorsFor(rows, fit).independent.max, 0)
  rows[2].mm = 52
  assert.deepEqual(fitStandards(rows), fit)
  close(errorsFor(rows, fit).independent.max, 2)
  assert.equal(errorsFor(rows, { pitch: 0.1 }).independent.count, 0)
})
test('repeated lengths fit errors in mm and do not average unweighted scale ratios', () => {
  const data = [known({ x: 40 }, 12.02), known({ x: 100 }, 29.93), known({ x: 200 }, 60.01)]
  const want = (40 * 12.02 + 100 * 29.93 + 200 * 60.01) / (40 ** 2 + 100 ** 2 + 200 ** 2)
  const scale = fitStandards(data)
  close(scale.x, want)
  assert.ok(errorsFor(data, scale).fit.rms < 0.05)
  close(fitStandards([known({ xyz: 1000 }, 25.4)]).xyz, 0.0254)
  assert.equal(outsideLimit({ check: true, mm: 20.03, error: 20 - 20.03 }, 0.03), false)
  assert.equal(outsideLimit({ check: true, mm: 20.03, error: 20 - 20.03 }, 0.029), true)
})
test('independent oblique reference distances work with mixed magnitudes', () => {
  let v = 37
  const rnd = () => (v = Math.imul(16807, v) >>> 0) / 2 ** 32
  for (let trial = 0; trial < 1000; trial++) {
    const base = [rnd() + 0.01, rnd() + 0.01, rnd() + 0.01]
    const rows = Array.from({ length: 7 }, (_, i) => {
      const span = [rnd() * 900, rnd() * 2000, rnd() * 200]
      return known(
        { x: span[0], pitch: span[1], z: span[2] },
        Math.hypot(...span.map((x, j) => x * base[j])),
        i === 6,
      )
    })
    const scale = fitStandards(rows)
    close(scale.x, base[0])
    close(scale.pitch, base[1])
    close(scale.z, base[2])
    assert.ok(errorsFor(rows, scale).independent.max < 1e-9)
  }
  const rows = [
    known({ x: 0.001, pitch: 100 }, Math.hypot(1, 2)),
    known({ x: 0.002, pitch: 50 }, Math.hypot(2, 1)),
  ]
  close(fitStandards(rows).x, 1000)
  close(fitStandards(rows).pitch, 0.02)
})
test('never infer two axes from one diagonal, near-parallel spans or a negative squared solution', () => {
  const a = known({ column: 3, pitch: 4 }, 1)
  assert.throws(() => fitStandards([a]), /无法区分/)
  assert.throws(() => fitStandards([a, known({ column: 6, pitch: 8.0001 }, 2)]), /方向/)
  assert.throws(() => fitStandards([a, known({ column: 3 }, 2)]), /正的比例/)
  assert.throws(() => fitStandards([known({ pitch: 12 }, 1, true)]), /标定/)
  for (const span of [{ pitch: 0 }, { z: NaN }, { column: 1, x: 1 }, { xyz: 4, z: 1 }, { typo: 1 }, {}])
    assert.throws(() => validateStandard(known(span, 2)))
  assert.throws(() => fitStandards(Array(129).fill(a)))
})
test('use one-axis calibration only where the distance is identifiable', () => {
  const a = { x: 2, y: 4 },
    b = { x: 2, y: 14 },
    scale = { pitch: 0.1 }
  const read = to => gridDistance(a, to, scale).readings.map(v => [v.value, v.unit])
  assert.deepEqual(read(b), [
    [1, 'mm'],
    [0, 'mm'],
    [1, 'mm'],
  ])
  assert.deepEqual(read({ x: 5, y: 8 }), [
    [5, 'px'],
    [3, 'px'],
    [0.4, 'mm'],
  ])
  const [dist] = gridDistance(a, { x: 5, y: 8 }, { ...scale, column: 0.2 }).readings
  close(dist.value, Math.hypot(0.6, 0.4))
})
test('portable calibration contains no local paths and checks the same source layout as plans', async () => {
  const e = new Engine()
  await e.index([], false, false, false, true)
  const ds = await e.open({ id: 0 })
  const book = {
    name: 'strip',
    tolerance: 0.02,
    rows: [known({ z: 30 }, 3), known({ pitch: 240 }, 24, true)],
  }
  const file = calibrationFile(ds, book, { column: 0.1, pitch: 0.1, z: 0.1 })
  const text = JSON.stringify(file)
  assert.ok(!text.includes(ds.name))
  assert.deepEqual(readCalibration(await e.open({ id: 1 }), text), file)
  for (const override of [{ cols: 404 }, { strip: false }, { paired: true }, { raw: { cols: 288 } }])
    assert.throws(() => readCalibration({ ...ds, ...override }, text))
  for (const change of [
    { name: 'a\nb' },
    { rows: 122 },
    { tolerance: -1 },
    { rows: [known({ xyz: 3 }, 3)] },
  ])
    assert.throws(() => readCalibration(ds, JSON.stringify({ ...file, book: { ...book, ...change } })))
  assert.throws(() => calibrationFile(ds, newBook(), {}))
  assert.throws(() => readCalibration(ds, text.replace('calibration-1', 'calibration-9')))
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { input, open } from './helpers.mjs'
import { extract } from '../app/extract.ts'
import { makeCloud } from '../app/cloud.ts'
import { makeMesh, defaultMesh } from '../app/mesh.ts'
import { inspectTiming, defaultTiming } from '../app/timing.ts'
import { inspectScan } from '../app/inspection.ts'
import { npy } from '../app/numeric.ts'
import { ply } from '../app/points.ts'
import { readPoint } from '../app/model.ts'

const table = (vary = true, skip = []) => {
  const cells = []
  for (let r = 0; r < 12; r++)
    for (let c = 0; c < 7; c++) {
      if (skip.includes(r * 7 + c)) continue
      cells.push(
        [
          r,
          c,
          c * 3 + (vary ? r / 10 : 0),
          10 * c + r,
          100 + r,
          c === 1 && r === 2 ? 0 : 1,
          r * 200,
          r * 4 - 10,
          500 + r,
        ].join(';'),
      )
    }
  return (
    'scan_line;column;X (mm);Z;Intensity;valid;timestamp_us;encoder;device_line\n' +
    cells.reverse().join('\n')
  )
}
const source = text => open([input('sample.csv', text)])
const box = { left: 1, right: 6, top: 1, bottom: 8 }
const scale = { x: 1, pitch: 0.2, z: 1 }
test('scrambled long table preserves actual per-line X, raw invalid Z, holes, clock and paired intensity', async () => {
  const { engine, ds, settings } = await source(table(true, [3]))
  assert.equal(ds.cols, 7)
  assert.equal(ds.rows, 12)
  assert.equal(ds.axis, true)
  assert.equal(ds.coordinates, undefined)
  const absent = await engine.probe({ line: 0, col: 3 }, settings)
  assert.equal(absent.valid, false)
  const invalid = await engine.probe({ line: 2, col: 1 }, settings)
  assert.equal(invalid.valid, false)
  assert.equal(invalid.value, 12)
  assert.deepEqual(invalid.image, [102])
  const s = await engine.section(4, 'height', settings)
  assert.deepEqual([...s.x], [0.4, 3.4, 6.4, 9.4, 12.4, 15.4, 18.4])
  assert.equal(s.values[2], 24)
  const data = await makeCloud(engine, { top: 0, left: 0, right: 7, bottom: 12 }, settings)
  const target = data.xyz.findIndex((v, k) => k % 3 === 0 && Math.abs(v - 6.4) < 1e-6)
  assert.equal(data.xyz[target + 2], 24)
  const mesh = await makeMesh(engine, box, settings, { ...defaultMesh(), jump: 100 })
  assert.ok(mesh.xyz.some((v, i) => i % 3 === 0 && Math.abs(v - 6.4) < 1e-6))
  const t = await inspectTiming(engine, {
    spec: { ...defaultTiming(), native: 'us', scale: 0.05, sampling: { kind: 'ply' } },
    source: { settings, scale },
    bytes: 1e7,
  })
  assert.equal(t.records, 12)
  assert.equal(t.speed, 1000)
  assert.equal(t.uniform, true)
  const cloud = ply(await t.measured.ply.arrayBuffer())
  assert.equal(cloud.total, 82)
  const point = readPoint(cloud, 4 * 7 + 2 - 2)
  assert.ok(Math.abs(point.xyz[0] - 6.4) < 1e-6)
  assert.equal(point.xyz[2], 24)
})
test('crop and recrop keep each X value, choose 1D axes only for columns shared by all rows', async () => {
  for (const vary of [true, false]) {
    const { engine, settings } = await source(table(vary))
    const cut = await extract(engine, { settings, box, scale })
    const files = unzipSync(new Uint8Array(await cut.arrayBuffer()))
    const a = npy(files['x_axis.npy'].slice().buffer)
    assert.equal(a.width, 5)
    assert.equal(a.height, vary ? 7 : 1)
    const reloaded = await open([input('cut.npz', cut)])
    const p = await reloaded.engine.probe({ line: 3, col: 1 }, reloaded.settings)
    assert.equal(p.x, vary ? 6.4 : 6)
    assert.equal(p.value, 24)
    assert.equal(p.sensor.counter, 504)
    assert.equal(p.sensor.encoder, 6)
    assert.equal((await reloaded.engine.probe({ line: 1, col: 0 }, reloaded.settings)).valid, false)
    const again = await extract(reloaded.engine, {
      settings: reloaded.settings,
      box: { top: 2, bottom: 6, left: 1, right: 4 },
      scale,
    })
    const next = await open([input('again.npz', again)])
    assert.equal((await next.engine.section(1, 'height', next.settings)).x[0], p.x)
  }
})
test('explicit XYZ grid, intensity-only lines, shared clocks, missing rows and no assumed Y', async () => {
  const xyz = await source('row,column,x,y,z,gray\n1,1,12,34,56,120\n0,0,0,0,0,10\n0,1,1,0,2,100')
  assert.equal(xyz.ds.coordinates, 'map')
  const p = await xyz.engine.probe({ line: 1, col: 1 }, xyz.settings)
  assert.deepEqual([p.x, p.y, p.value, ...p.image], [12, 34, 56, 120])
  assert.equal((await xyz.engine.probe({ line: 0, col: 0 }, xyz.settings)).valid, true)
  const img = await source('line,col,gray,time_ticks\n0,0,9,100\n0,1,8,\n2,1,7,210\n2,0,6,')
  assert.equal(img.ds.kind, 'image')
  const t = await inspectTiming(img.engine, { spec: { ...defaultTiming(), native: true }, bytes: 0 })
  assert.equal(t.missing, 1)
  assert.equal(t.records, 2)
  assert.deepEqual([...(await img.engine.section(2, 'image', img.settings)).values], [6, 7])
  const z = await source('row,col,height\n0,1,8\n0,0,1\n1,0,1\n1,1,8')
  assert.equal(z.ds.axis, false)
  const d = await source('line,col,x,z\n0,0,2,7\n0,1,4,8\n1,0,3,7\n1,1,5,8')
  assert.equal((await inspectScan(d.engine, d.settings)).counts.repeated, undefined)
})
test('bad positions, oversized expansions, duplicate slots and conflicting times fail explicitly', async () => {
  for (const [text, reason] of [
    ['line,column,z\n2,3,4\n2,3,8', /重复.*1.*2/],
    ['line,column,x,z\n2.5,0,3,4', /行列号/],
    ['line,column,z\n,3,4', /行列号/],
    ['line,column,z\n0,0,0\n19999,1999,0', /展开/],
    ['line,column,col,z\n1,2,3,4', /歧义/],
    ['line,column,z,encoder\n1,2,3,23\n1,3,3,24', /时序值/],
    ['line,column,z,valid\n1,2,3,2', /标志/],
    ['line,column,y,z\n1,2,3,4', /需要 X/],
  ])
    await assert.rejects(source(text), reason)
})

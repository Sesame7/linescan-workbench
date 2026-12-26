import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { Engine } from '../app/data.ts'
import { defaults, processPoints } from '../app/processing.ts'
import { standard } from '../app/inspection.ts'
import { makePlan, readPlan, planText, rawLayout } from '../app/plan.ts'
import { sweep } from '../app/sweep.ts'
import { grade } from '../app/series.ts'
import { open, pgm, input } from './helpers.mjs'

const { ds, settings } = await open([input('private/test1.pgm', pgm(8, 15))])
const spec = { channel: 'image', tool: 'band', start: 0, end: 15, pins: [1, 6] }
const rule = { metric: 'mean', low: 5, high: 90, consecutive: 2, minValid: 90 }
const action = { kind: 'series', spec, rule }
const scale = { column: 0.2, pitch: 0.05 }
const plan = makePlan(ds, settings, scale, action)
const text = JSON.stringify(plan)
test('the two downloadable groove plans isolate the rounded ends of the same workpiece', async () => {
  const e = new Engine()
  await e.index([], false, true)
  const ds = await e.open({ id: 0 })
  for (const [name, n, over] of [
    ['groove', 567, 42],
    ['straight', 517, 0],
  ]) {
    const raw = await readFile(new URL('../docs/plans/' + name + '.lsw.json', import.meta.url), 'utf8')
    const plan = readPlan(raw, ds)
    const { spec, rule } = plan.action
    const s = await sweep(e, { settings: { ...ds.defaults, ...plan.settings }, scale: plan.scale, spec })
    const g = grade(s, rule)
    assert.deepEqual([g.count, g.valid, g.over, g.field.unit], [n, n, over, 'mm'])
    assert.equal(g.values[768 - spec.start], 8)
    assert.equal(s.values[1][768 - spec.start], -3)
  }
})
test('a saved series has no source path, pixel data, rendering or prior decisions and runs on a second length', async () => {
  assert.doesNotMatch(text, /private|test1|path|palette|gamma|verdict|values/)
  assert.deepEqual(readPlan(text, ds), plan)
  const second = await open([
    input(
      'other.pgm',
      pgm(8, 11, (x, y) => (y >= 6 ? 111 : 42)),
    ),
  ])
  const u = readPlan('\uFEFF' + text, second.ds)
  assert.equal(u.action.spec.end, 11)
  const results = await sweep(second.engine, {
    spec: u.action.spec,
    settings: { ...second.settings, ...u.settings },
    scale: u.scale,
  })
  assert.equal(grade(results, u.action.rule).over, 5)
  const limited = makePlan(ds, settings, scale, { ...action, spec: { ...spec, start: 7 } })
  assert.throws(() => readPlan(JSON.stringify(limited), second.ds), /范围/)
  assert.equal(ds.defaults.reverse, false)
  assert.equal(plan.action.spec.end, 15)
})
test('malformed, incompatible and unsafe plans are rejected without mutating the current dataset', async () => {
  const original = structuredClone(ds)
  const reject = change => {
    const bad = structuredClone(plan)
    change(bad)
    assert.throws(() => readPlan(JSON.stringify(bad), ds))
  }
  reject(p => p.input.cols++)
  reject(p => (p.input.rgb = true))
  reject(p => (p.input.axis = true))
  reject(p => (p.input.preset = 'reference'))
  reject(p => (p.input.image = 'unknown'))
  reject(p => (p.unit = 'mm'))
  reject(p => (p.schema = 'future'))
  reject(p => (p.settings.offset = 1))
  reject(p => (p.settings.reverse = 'false'))
  reject(p => (p.settings.pitch = 0))
  reject(p => (p.settings.floor = '0'))
  reject(p => (p.scale.column = -1))
  reject(p => (p.scale['constructor'] = 'input'))
  reject(p => (p.action.kind = '__proto__'))
  reject(p => (p.action.spec.pins = [1, 40]))
  reject(p => (p.action.spec.start = 4))
  reject(p => (p.action.spec.end = null))
  reject(p => (p.action.spec.tool = ['step']))
  reject(p => (p.action.spec.channel = ['image']))
  reject(p => (p.action.rule.metric = '<img>'))
  reject(p => (p.action.rule.low = 101))
  reject(p => (p.action.rule.consecutive = 0.5))
  reject(p => (p.action.rule.minValid = 101))
  reject(p => delete p.action.rule.high)
  reject(p => (p.action.rule = null))
  assert.throws(() => readPlan('not JSON', ds), /解析/)
  await assert.rejects(planText(new File(['x'.repeat(65537)], 'big.json')), /64 KiB/)
  const p = readPlan(text.replace('"step":1', '"step":1,"__proto__":{"bad":true},"image":"x"'), ds)
  assert.equal(p.settings.image, undefined)
  assert.equal({}.bad, undefined)
  assert.deepEqual(ds, original)
})
test('RAW schemes keep byte order, header, pitch and validity filters and reject a different row stride', async () => {
  const e = new Engine()
  const raw = { cols: 4, format: 'u2', little: false, mode: 'height', skip: 4, stride: 10 }
  await e.index([input('device.raw', new Uint8Array(64))])
  const ds = await e.open({ id: 0, raw })
  const settings = { ...ds.defaults, floor: -1, ceiling: 1999, missing: 0, pitch: 0.25, reverse: true }
  const a = { kind: 'series', spec: { ...spec, pins: [0, 3], channel: 'height', end: 6 }, rule }
  const s = makePlan(ds, settings, { ...scale, z: 0.01 }, a)
  const serialized = JSON.stringify(s)
  assert.deepEqual(rawLayout(serialized, 84), raw)
  assert.throws(() => rawLayout(serialized, 85), /余/)
  const loaded = readPlan(serialized, ds)
  assert.equal(loaded.unit, 'mm')
  assert.equal(loaded.settings.missing, 0)
  assert.equal(loaded.settings.pitch, 0.25)
  assert.equal(loaded.settings.reverse, true)
  assert.throws(() => readPlan(serialized, { ...ds, raw: { ...raw, stride: 12 } }), /RAW/)
  assert.throws(() => readPlan(serialized.replace('"z":0.01', '"z":null'), ds), /标定/)
})
test('acquisition criteria survive file roundtrip and invalid percentages stop before processing', () => {
  const p = makePlan(ds, settings, scale, {
    kind: 'inspection',
    criteria: { ...standard, exposure: 92, detail: 32, white: 246 },
  })
  assert.deepEqual(readPlan(JSON.stringify(p), ds), p)
  p.action.criteria.coverage = 900
  assert.throws(() => readPlan(JSON.stringify(p), ds), /阈值/)
})
test('a cloud scheme retains its physical reference, never an index into an old preview', async () => {
  const xyz = []
  for (let x = 0; x < 12; x++)
    for (let y = 0; y < 10; y++) xyz.push(x, y, x > 2 && x < 9 && y > 2 && y < 8 ? 10 : 2)
  const axes = { x: 1, y: 1, z: 1, unit: 'mm' }
  const params = { ...defaults(false), anchors: [0, 1, 10], offset: 1, neighbors: 0 }
  const a = await processPoints({ xyz: Float64Array.from(xyz), axes, params })
  const data = {
    ...ds,
    kind: 'points',
    cols: 0,
    defaults: { ...settings, image: undefined },
    format: 'PLY',
  }
  const recipe = { kind: 'processing', params, area: null }
  assert.throws(() => makePlan(data, settings, { xyz: 1 }, recipe), /索引/)
  const { center, normal } = a.datum
  recipe.params = { ...params, anchors: [], fixed: { center, normal } }
  const p = makePlan(data, settings, { xyz: 1 }, recipe)
  const loaded = readPlan(JSON.stringify(p), data)
  const q = loaded.action.params
  const shifted = Float64Array.from(xyz, (v, i) => (i % 3 === 2 && v === 10 ? 11 : v))
  const b = await processPoints({ xyz: shifted, axes, params: q })
  assert.equal(b.datum.source, 'fixed')
  assert.deepEqual(b.datum.normal, normal)
  assert.deepEqual([a.parts[0].height, b.parts[0].height], [8, 9])
  await assert.rejects(
    processPoints({
      xyz: shifted,
      axes,
      params: { ...q, fixed: { normal, center: { ...center, z: 44 } } },
    }),
    /固定基准/,
  )
  const bad = change => {
    const other = structuredClone(loaded)
    change(other.action.params)
    assert.throws(() => readPlan(JSON.stringify(other), data))
  }
  bad(q => (q.fixed.normal.z = 2))
  bad(q => (q.direction = 'x'))
  bad(q => (q.minimum = -2))
  bad(q => (q.link = 'grid'))
  bad(q => (q.search = '5'))
})

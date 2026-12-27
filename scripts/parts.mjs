import { readFile, writeFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { Engine } from '../app/data.ts'
import { Registration } from '../app/register.ts'
import { makePlan } from '../app/plan.ts'
import { inspectSurface, defaultSurface, surfaceStatus } from '../app/surface.ts'
import { groupLabel, lineCount } from '../app/model.ts'
import { evaluate } from '../app/batch.ts'
import { learnFeature, locateFeatures } from '../app/feature.ts'
import { suiteOf, toJSON } from '../app/suite.ts'
import { signatures, alignment, ranges, files } from './manifest.mjs'
import assert from 'node:assert/strict'
import { sampleData } from './sample-data.mjs'

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const save = (name, doc) =>
  writeFile(new URL(`../docs/plans/${name}.lsw.json`, import.meta.url), toJSON({ ...doc, version }))
const channel = 'image'
const height = { low: null, high: null }
const plan = (ds, spec) => ({ ...makePlan(ds, ds.defaults, {}, { kind: 'feature', spec }), version })

const sample = await sampleData()
globalThis.__EXAMPLE__ = sample.packed.toString('base64')
globalThis.__EXAMPLE_WIDTH__ = sample.width
globalThis.__EXAMPLE_HEIGHT__ = sample.height
globalThis.__EXAMPLE_SIZE__ = sample.size
const demo = new Engine()
await demo.index([], true)
const ds = await demo.open({ id: 0 })
const model = await learnFeature(demo, {
  channel,
  settings: ds.defaults,
  box: { left: 347, top: 345, right: 383, bottom: 381 },
})
const spec = {
  model,
  channel,
  box: { left: 0, right: 720, top: 0, bottom: 2850 },
  similarity: 66,
  expected: 2,
  shift: null,
  radius: 0,
  local: false,
  height,
}
const found = await locateFeatures(demo, { settings: ds.defaults, scale: {}, spec })
assert.equal(found.status, 'ok')
assert.deepEqual(
  found.items.map(p => [p.col, p.line]),
  [
    [365, 363],
    [363, 2194],
  ],
)
await save('bogie', plan(ds, spec))

if (process.argv.includes('--sample')) {
  const engine = new Engine(signatures, alignment, ranges)
  const items = await Promise.all(
    files.map(async row => {
      const path = 'data/' + row[6]
      return { path, file: await openAsBlob(new URL('../' + path, import.meta.url)) }
    }),
  )
  const { groups } = await engine.index(items)
  const reg = new Registration(alignment)
  const at = ({ col, line }) => ({
    left: Math.round(col) - 90,
    right: Math.round(col) + 90,
    top: Math.round(line) - 90,
    bottom: Math.round(line) + 90,
  })
  const targets = [
    { col: 1825, line: 9415 },
    { col: 1815, line: 18570 },
  ]
  const src = await engine.open({ id: 0 })
  assert.equal(src.presets, 'out')
  const template = await learnFeature(engine, { settings: src.defaults, channel, box: at(targets[0]) })
  // Only these two OUT footprints supply the models for both passes.
  const caps = await Promise.all(
    [9840, 19024].map(line =>
      learnFeature(engine, {
        settings: src.defaults,
        channel,
        box: { left: 1800, right: 2520, top: line - 360, bottom: line + 360 },
      }),
    ),
  )
  for (const group of groups) {
    const source = await engine.open({ id: group.id })
    const reverse = source.presets === 'in'
    const axles = []
    // Reference positions and R medians checked against the original X/R TIFFs.
    const expected = reverse
      ? [
          [
            [2161, 85782, -31.512817],
            [2159, 9630, -32.782959],
          ],
          [
            [2161, 76351, -63.598511],
            [2161, 18648, -63.670532],
          ],
        ]
      : [
          [
            [2160, 9840, -31.483276],
            [2157, 85589, -31.429688],
          ],
          [
            [2160, 19024, -64.313477],
            [2160, 76391, -63.441528],
          ],
        ]
    for (const [index, model] of caps.entries()) {
      const s = {
        model,
        channel,
        box: { left: 1740, right: 2580, top: 0, bottom: lineCount(source) },
        reverse,
        spread: true,
        local: false,
        radius: 0,
        shift: null,
        similarity: 84,
        expected: 2,
        height,
      }
      const result = await locateFeatures(engine, { settings: source.defaults, scale: {}, spec: s })
      assert.equal(result.positions, 11522951)
      assert.equal(result.status, 'ok')
      for (const [i, p] of result.items.entries()) {
        const [col, line, z] = expected[index][i]
        assert.equal(p.line, line)
        assert.equal(p.col, col)
        assert.ok(Math.abs(p.height - z) < 0.000001)
        if (i === Number(!reverse))
          assert.equal(p.gapLines, Math.abs(expected[index][0][1] - expected[index][1][1]))
        console.log(source.presets, index ? 'light' : 'dark', col, line, p.score, p.height)
      }
      axles.push({ name: index ? '浅色端盖' : '深色端盖', plan: plan(source, s) })
    }
    await save('axle-' + source.presets, suiteOf('轴箱区域 · ' + source.presets.toUpperCase(), axles))
    const tasks = []
    for (const [index, b] of targets.entries()) {
      const box = at(reverse ? reg.map('out', b.line, b.col) : b)
      const s = {
        model: template,
        channel,
        box,
        similarity: 65,
        expected: null,
        shift: 8,
        radius: 40,
        local: true,
        height,
        reverse,
        spread: true,
      }
      const result = await locateFeatures(engine, { settings: source.defaults, scale: {}, spec: s })
      assert.equal(result.status, 'ok')
      const { col, line, score, height: z } = result.items[0]
      console.log(source.presets, index + 1, col, line, score, z)
      tasks.push({ name: '部件 ' + (index + 1), plan: plan(source, s) })
    }
    await save('bolt-' + source.presets, suiteOf('部件复测 · ' + source.presets.toUpperCase(), tasks))
    const comparison = []
    for (const [index, b] of [
      targets[0],
      { col: 1813, line: 18570 },
      { col: 1700, line: 34991 },
      { col: 2100, line: 49701 },
    ].entries()) {
      const p = reverse ? reg.map('out', b.line, b.col) : b
      const col = Math.round(p.col),
        line = Math.round(p.line)
      const peer = {
        name: groupLabel(groups.find(g => g.id === source.otherId)),
        dx: 0,
        dy: 0,
        radius: 0,
        pass: true,
        block: 5,
        reverse: true,
        center: true,
      }
      const spec = {
        ...defaultSurface(),
        baseline: 'peer',
        channel: 'height',
        box: { left: col - 95, right: col + 95, top: line - 95, bottom: line + 95 },
        peer,
      }
      const s = await inspectSurface(engine, { spec, scale: {}, settings: source.defaults })
      assert.equal(s.total, 1444)
      assert.equal(s.valid, (reverse ? [1355, 1354, 1444, 1444] : [1352, 1356, 1444, 1444])[index])
      const expected = [-2.33, -1.195, 1.4, 0.51][index] * (reverse ? -1 : 1)
      assert.ok(Math.abs(s.blocks.median - expected) < 0.003)
      assert.ok(s.match.score > 0.85)
      assert.equal(surfaceStatus(s).incomplete, index < 2)
      console.log(source.presets, line, s.valid, s.blocks.median, s.match.score)
      comparison.push({
        name: '行 ' + line,
        plan: { ...makePlan(source, source.defaults, {}, { kind: 'surface', spec }), version },
      })
    }
    const reference = await engine.select({ id: source.otherId })
    assert.equal((await evaluate(reference, comparison[0].plan, 0)).status, 'skip')
    await save(
      'compare-' + source.presets,
      suiteOf('过车高度差 · ' + source.presets.toUpperCase(), comparison),
    )
  }
}

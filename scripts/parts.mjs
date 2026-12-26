import { readFile, writeFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { Engine } from '../app/data.ts'
import { Registration } from '../app/register.ts'
import { makePlan } from '../app/plan.ts'
import { learnFeature, locateFeatures } from '../app/feature.ts'
import { suiteOf, toJSON } from '../app/suite.ts'
import { signatures, alignment, ranges, files } from './manifest.mjs'
import assert from 'node:assert/strict'

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const save = (name, doc) =>
  writeFile(new URL(`../docs/plans/${name}.lsw.json`, import.meta.url), toJSON({ ...doc, version }))
const channel = 'image'
const height = { low: null, high: null }
const plan = (ds, spec) => ({ ...makePlan(ds, ds.defaults, {}, { kind: 'feature', spec }), version })

globalThis.__EXAMPLE__ = (await readFile(new URL('../assets/bogie.bin', import.meta.url))).toString(
  'base64',
)
globalThis.__EXAMPLE_WIDTH__ = 720
globalThis.__EXAMPLE_HEIGHT__ = 2850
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
  for (const group of groups) {
    const source = await engine.open({ id: group.id })
    const reverse = source.presets === 'in'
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
  }
}

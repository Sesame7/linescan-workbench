import { readFile, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { regenerate } from '../app/batch.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf, toJSON, unpack } from '../app/suite.ts'
import { planeFrames } from './laser-standards.mjs'
import { motionSample } from './motion-sample.mjs'

const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
const fileFor = id => new URL('../docs/plans/' + id + '.lsw.json', import.meta.url)

async function build(planId, raw, id, name, first, actions) {
  const engine = new Engine()
  await engine.index([{ path: 'scan.zip', file: new Blob([zipSync(raw, { level: 1 })]) }])
  const args = { id: 0 }
  const ds = await engine.open(args)
  const plan = unpack(await readFile(fileFor(planId), 'utf8'), ds).tasks[0].plan
  const file = await regenerate(engine, { args, plan }, () => {})
  const reader = new Engine()
  await reader.index([{ path: file.name, file }])
  const output = await reader.open({ id: 0 })
  const tasks = actions.map(([name, action]) => ({
    name,
    from: 1,
    plan: makePlan(output, output.defaults, output.cut.scale, action),
  }))
  const suite = unpack(toJSON(suiteOf(name, [{ name: first, plan }, ...tasks])), ds)
  suite.version = version
  for (const t of suite.tasks) t.plan.version = version
  await writeFile(fileFor(id), toJSON(suite))
}
const band = (name, tool, pins, start, end, low, high) => [
  name,
  {
    kind: 'series',
    spec: { channel: 'height', tool, pins, start, end },
    rule: { metric: tool === 'step' ? 'step' : 'width', low, high, minValid: 95, consecutive: 3 },
  },
]
await build('laser-standards', planeFrames(), 'laser-steps', '凸台复测', '激光重建', [
  band('左台阶', 'step', [0, 6, 85, 91], 26, 37, 1.75, 1.85),
  band('右台阶', 'step', [310, 319, 222, 228], 23, 44, 2.56, 2.74),
])
await build('variable-feed', motionSample('01-feed'), 'feed-holes', '等距孔列', '编码器行程', [
  [
    '孔数与间距',
    {
      kind: 'pattern',
      spec: {
        box: { left: 116, right: 125, top: 14, bottom: 1266 },
        channel: 'height',
        sampleBand: false,
        rule: {
          inverted: true,
          along: true,
          count: 8,
          weak: null,
          pitch: 160,
          tolerance: 5,
          minValid: 95,
        },
      },
    },
  ],
  band('首孔半高宽', 'groove', [67, 173], 76, 85, 6, 6.4),
])

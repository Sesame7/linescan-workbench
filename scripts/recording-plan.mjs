import { readFile, writeFile } from 'node:fs/promises'
import { Engine } from '../app/data.ts'
import { standard } from '../app/inspection.ts'
import { defaultTiming } from '../app/timing.ts'
import { stripWidth } from '../app/strip.ts'
import { exampleLines } from '../app/line-example.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const engine = new Engine()
const file = await exampleLines()
await engine.index([{ path: file.name, file }])
const ds = await engine.open({ id: 0 })
const scale = { column: 0.1, pitch: 0.1, z: 0.1 }
const task = (name, action) => ({ name, plan: { ...makePlan(ds, ds.defaults, scale, action), version } })
const suite = suiteOf('带材采集与复测', [
  task('采集时序', {
    kind: 'timing',
    spec: {
      ...defaultTiming(),
      native: 'us',
      scale: 0.025,
      pulses: 4,
      interval: 5000,
      direction: 1,
      require: 'both',
    },
  }),
  task('有效采样', { kind: 'inspection', criteria: standard }),
  task('带材宽度', { kind: 'series', ...stripWidth() }),
])
suite.version = version
await writeFile(new URL('../docs/plans/recording.lsw.json', import.meta.url), toJSON(suite))

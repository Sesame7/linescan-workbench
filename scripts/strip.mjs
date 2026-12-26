import { readFile, writeFile } from 'node:fs/promises'
import { Engine } from '../app/data.ts'
import { stripWidth, stripSurface } from '../app/strip.ts'
import { makePlan } from '../app/plan.ts'
import { teach } from '../app/locate.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const engine = new Engine()
await engine.index([], false, false, false, true)
const ds = await engine.open({ id: 0 })
const settings = ds.defaults,
  scale = { column: 0.1, pitch: 0.1, z: 0.1 }
const task = (name, action) => ({ name, plan: { ...makePlan(ds, settings, scale, action), version } })
const pins = [115, 173]
const pattern = teach(await engine.section(384, 'height', settings), pins)
const groove = task('槽宽跟踪', {
  kind: 'series',
  spec: {
    channel: 'height',
    tool: 'groove',
    start: 0,
    end: 768,
    pins,
    tracking: { pattern, radius: 16, minimum: 0.9 },
  },
  rule: { metric: 'width', low: 3.19, high: 3.21, consecutive: 3, minValid: 100 },
})
const suite = suiteOf('带材检测', [
  task('带材宽度', { kind: 'series', ...stripWidth() }),
  groove,
  task('平坦区偏差', { kind: 'surface', spec: stripSurface() }),
])
suite.version = version
await writeFile(new URL('../docs/plans/strip.lsw.json', import.meta.url), toJSON(suite))

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { defaultTiming } from '../app/timing.ts'
import { makePlan } from '../app/plan.ts'
import { toJSON } from '../app/suite.ts'

export const motionSize = { width: 240, rows: 160, frames: 8 }
export const pulsesAt = line =>
  5 * line + 5 * Math.max(0, line - 320) + 5 * Math.max(0, line - 640) - 5 * Math.max(0, line - 960)
export const samplingCondition = () => ({
  ...defaultTiming(),
  pulses: 10,
  scale: 0.01,
  interval: 200,
  require: 'both',
  sampling: { pitch: 0.1, tolerance: 0.05 },
})
const frame = (type, width, height, array) =>
  new Uint8Array(
    Buffer.concat([
      Buffer.from(type + '\n' + width + ' ' + height + '\n' + (type === 'Pf' ? '-1.0' : '255') + '\n'),
      Buffer.from(array.buffer),
    ]),
  )

// Eight identical counterbores on a 16 mm pitch. Geometry is expressed in
// physical travel, independent of the variable-rate sampling clock.
export function motionSample(mode = 'all') {
  const { width, rows, frames } = motionSize
  const files = {}
  for (const [group, sign] of [
    ['01-feed', 1],
    ['02-reverse', -1],
    ['03-stall', 1],
  ]) {
    if (mode !== 'all' && mode !== group) continue
    let log = 'line,timestamp_us,encoder\r\n'
    for (let f = 0; f < frames; f++) {
      const image = new Uint8Array(width * rows)
      const z = new Float32Array(width * rows)
      for (let i = 0; i < rows; i++) {
        const k = f * rows + i
        const count = pulsesAt(k)
        const y = count / 100
        const encoder = group === '03-stall' && k === 655 ? pulsesAt(k - 1) : count
        log += k + ',' + k * 200 + ',' + (8501 + sign * encoder) + '\r\n'
        for (let col = 0; col < width; col++) {
          const x = (col - 120) / 10,
            d = Math.hypot(x, (y % 16) - 8)
          const band = Math.min(10.5 - Math.abs(x), y - 0.75, 127.25 - y)
          const ring = d < 3.1 ? 0 : d < 4 ? 2.3 : d < 4.4 ? 2.3 + 1.75 * (d - 4) : 3
          const h = band < 0 ? 0 : Math.min((3 * band) / 0.4, ring)
          const tone = h === 0 ? 20 : h < 2.99 ? 72 + Math.round(12 * h) : 180
          image[i * width + col] = tone + Math.round(4 * Math.sin(col * 0.47) + 3 * Math.sin(10 * y))
          z[(rows - 1 - i) * width + col] = h
        }
      }
      const prefix = group + '/scan_' + (41 + f)
      files[prefix + '_gray.pgm'] = frame('P5', width, rows, image)
      files[prefix + '_height.pfm'] = frame('Pf', width, rows, z)
    }
    files[group + '/scan.timing.csv'] = new TextEncoder().encode(log)
  }
  return files
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const data = zipSync(motionSample(), { level: 5 })
  const path = process.argv[2] ?? 'work/variable-feed.zip'
  await writeFile(path, data)
  const e = new Engine()
  const index = await e.index([{ path: 'feed.zip', file: new Blob([data]) }])
  const ds = await e.open({ id: 0 })
  const scale = { column: 0.1, z: 1 }
  const plan = makePlan(ds, { ...ds.defaults, pitch: 0.1, step: 0.1 }, scale, {
    kind: 'timing',
    spec: samplingCondition(),
  })
  plan.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  await writeFile(new URL('../docs/plans/variable-feed.lsw.json', import.meta.url), toJSON(plan))
  const scan = makePlan(ds, ds.defaults, scale, {
    kind: 'timing',
    spec: { ...samplingCondition(), sampling: { kind: 'ply' } },
  })
  scan.version = plan.version
  await writeFile(new URL('../docs/plans/encoder-cloud.lsw.json', import.meta.url), toJSON(scan))
  console.log(
    path,
    data.length,
    index.groups.map(g => g.caption),
    ds.timing,
  )
}

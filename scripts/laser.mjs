import { writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { defaultLaser } from '../app/laser.ts'
import { makePlan } from '../app/plan.ts'
import { toJSON } from '../app/suite.ts'

export const laserSize = { width: 384, height: 176, frames: 96 }
export const scanPlan = ds => ({
  ...defaultLaser(ds),
  depth: -0.05,
  transverse: 0.2,
  travel: 0.8,
  zero: 122,
  minValid: 92,
})
// Camera rows encode a rounded longitudinal rib, two bosses, then a recess.
// Geometry is independent of noise, reflections, clipping and dropped frames.
export function idealCenter(x, i) {
  const rib = 42 * Math.exp(-(((x - 174 - 14 * Math.sin(i / 19)) / 32) ** 4))
  const boss = (cx, cy, r) => Math.exp(-((Math.hypot(x - cx, 4 * (i - cy)) / r) ** 4))
  return 122 - rib - 29 * boss(66, 26, 36) - 29 * boss(66, 70, 36) + 18 * boss(305, 49, 42)
}
export function laserFrames(faults = false) {
  const { width, height, frames } = laserSize
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
  const files = {}
  let state = 9120
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let i = 0; i < frames; i++) {
    if (faults && i === 40) continue
    const data = new Uint8Array(head.length + width * height)
    data.set(head)
    for (let x = 0; x < width; x++) {
      const gap = faults && i >= 64 && i < 69 && x >= 172 && x < 250
      const double = faults && i === 52 && x >= 100 && x < 221
      const c = faults && i === 81 && x < 84 ? 174.9 : idealCenter(x, i)
      const strength = faults && i === 7 ? 330 : 184 + 12 * Math.sin(x / 21)
      for (let y = 0, k = head.length + x; y < height; y++, k += width) {
        const light = d => (Math.abs(d) > 10 ? 0 : strength * Math.exp(-((d / 2.45) ** 2)))
        const v =
          10 +
          Math.cos(x / 11) +
          1.7 * (rand() + rand() - 1) +
          (gap ? 0 : light(y - c)) +
          (double ? light(y - 42) : 0)
        data[k] = Math.min(255, Math.round(v))
      }
    }
    files['scan_' + (1001 + i) + '.pgm'] = data
  }
  return files
}
export function laserSample() {
  const groups = ['01-reference', '02-reflections']
  return Object.fromEntries(
    groups.flatMap((d, i) => Object.entries(laserFrames(i > 0)).map(([name, v]) => [d + '/' + name, v])),
  )
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const bytes = zipSync(laserSample(), { level: 3 })
  const path = process.argv[2] ?? 'work/laser-scenes.zip'
  await writeFile(path, bytes)
  const e = new Engine()
  await e.index([{ path: 'laser.zip', file: new Blob([bytes]) }])
  const ds = await e.open({ id: 0 })
  const plan = makePlan(ds, ds.defaults, {}, { kind: 'laser', spec: scanPlan(ds) })
  plan.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  await writeFile(new URL('../docs/plans/laser.lsw.json', import.meta.url), toJSON(plan))
  console.log(path, bytes.length)
}

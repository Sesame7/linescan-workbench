import { writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { defaultLaser } from '../app/laser.ts'
import { fitLaser } from '../app/laser-standard.ts'
import { makePlan } from '../app/plan.ts'
import { toJSON } from '../app/suite.ts'

export const camera = { w: 320, h: 160, frames: 64 }
// The neutral plane bows across the sensor. Gain and offset vary independently.
// Units here belong to the synthetic fixture, not to a particular camera.
export function surface(x, f) {
  const boss = (cx, cy, r) => Math.exp(-((Math.hypot(x - cx, (f - cy) * 3) / r) ** 6))
  if (x >= 260 && x < 270 && f >= 8 && f < 11) return 5.35
  return 0.9 + 1.8 * boss(88, 30, 55) + 2.7 * boss(225, 33, 49) - 0.55 * boss(225, 33, 20)
}
export const center = (x, z) => 122 + 8 * Math.sin(x / 77) + 0.025 * x - (15 + (4 * x) / camera.w) * z
export function planeFrames(vertical = false) {
  const { w, h, frames } = camera
  const head = new TextEncoder().encode(`P5\n${vertical ? h : w} ${vertical ? w : h}\n255\n`)
  const files = {}
  let seed = 192
  const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5
  for (const [name, z] of [
    ['01-part', null],
    ['02-low', 0],
    ['03-high', 5],
    ['04-check', 2.5],
  ]) {
    for (let f = 0; f < (z === null ? frames : 5); f++) {
      const a = new Uint8Array(head.length + w * h)
      a.set(head)
      for (let x = 0; x < w; x++) {
        const p = center(x, z ?? surface(x, f)) + 0.012 * noise()
        const dark = (z === 0 && x >= 21 && x < 24) || (z === 5 && f === 0)
        const saturate = (z === 5 && x === 40) || (z === null && f === 42 && x >= 160 && x < 200)
        const glare = z === 0 && x === 288
        for (let y = 0; y < h; y++) {
          const light = d =>
            Math.abs(d) > 10 ? 0 : (saturate ? 300 : 192) * Math.exp(-((d / 2.1) ** 2))
          const gray = 9 + noise() * 2 + (dark ? 0 : light(y - p)) + (glare ? light(y - 89) : 0)
          a[head.length + (vertical ? x * h + y : y * w + x)] = Math.min(255, Math.round(gray))
        }
      }
      files[name + '/camera_' + (1001 + f) + '.pgm'] = a
    }
  }
  return files
}
export function standardJob(ds, vertical = false) {
  return {
    settings: ds.defaults,
    spec: { ...defaultLaser(ds), vertical, minValid: 90, travel: 0.6, transverse: 0.2 },
    saturation: 255,
    low: { id: 1, frame: null, z: 0 },
    high: { id: 2, frame: null, z: 5 },
    verify: { id: 3, frame: null, z: 2.5 },
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = zipSync(planeFrames(), { level: 3 })
  const path = process.argv[2] ?? 'work/laser-standards.zip'
  await writeFile(path, input)
  const e = new Engine()
  const index = await e.index([{ path: 'planes.zip', file: new Blob([input]) }])
  console.log(index.groups.map(g => g.name))
  const ds = await e.open({ id: 0 })
  const job = standardJob(ds)
  const { calibration } = await fitLaser(e, job)
  const plan = makePlan(ds, ds.defaults, {}, { kind: 'laser', spec: { ...job.spec, calibration } })
  plan.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  await writeFile(new URL('../docs/plans/laser-standards.lsw.json', import.meta.url), toJSON(plan))
  console.log(path, input.length, calibration.valid, calibration.verification)
}

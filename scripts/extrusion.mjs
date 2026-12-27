import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { makePlan } from '../app/plan.ts'
import { toJSON } from '../app/suite.ts'
import { contourCsv } from '../app/contour.ts'

const width = 512,
  height = 1536
export const contourScale = { column: 0.1, pitch: 0.15, z: 1 }
const pins = [16, 496]
const ramp = (x, a, b) => Math.max(0, Math.min(1, (x - a) / (b - a)))
export function profileZ(col) {
  const x = (col - 256) * 0.1,
    u = Math.abs(x)
  const a = 1.7 * ramp(u, 6, 7.2) * ramp(u, 10.6, 9.4)
  const b = 2.6 * ramp(u, 15, 16.1) * ramp(u, 22, 21.7)
  const c = Math.sqrt(Math.max(0, 17 ** 2 - Math.min(u, 5) ** 2)) - 17
  const d = 0.9 * ramp(x, 17, 17.3) * ramp(x, 20, 19.7)
  return Math.fround(12 + a + b + c - d)
}
export const contourTruth = {
  low: [320, 386, 303],
  high: [689, 730, 180],
  short: [1337, 1337, 193],
  missing: [1000, 1031, 170, 229],
}
export const nominal = () =>
  [
    'x_mm,z_mm',
    ...Array.from({ length: width }, (_, i) => (i / 10).toFixed(1) + ',' + profileZ(i)),
  ].join('\n') + '\n'
export function extrusion(withDefects = true) {
  const z = new Float32Array(width * height)
  const curve = Array.from({ length: width }, (_, i) => profileZ(i))
  const { low, high, short, missing } = contourTruth
  for (let row = 0; row < height; row++) {
    const drift = row < 64 ? 0 : 0.42 * Math.sin((row - 64) / 260)
    for (let col = 0; col < width; col++) {
      const affected = ([a, b, k], radius) =>
        row < a || row > b ? 0 : Math.max(0, 1 - ((col - k) / radius) ** 2)
      let value = curve[col] + drift
      if (withDefects) {
        value += -0.72 * affected(low, 10) + 0.55 * affected(high, 14) + 0.5 * affected(short, 7)
        if (row >= missing[0] && row <= missing[1] && col >= missing[2] && col <= missing[3]) value = NaN
      }
      z[(height - 1 - row) * width + col] = value
    }
  }
  return new Uint8Array(Buffer.concat([Buffer.from('Pf\n512 1536\n-1.0\n'), Buffer.from(z.buffer)]))
}
export const profileSet = () =>
  zipSync(
    {
      '01-reference.pfm': extrusion(false),
      '02-extrusion.pfm': extrusion(),
      'truth.json': new TextEncoder().encode(toJSON(contourTruth)),
    },
    { level: 6 },
  )
export const profileAction = () => ({
  kind: 'series',
  spec: {
    tool: 'contour',
    channel: 'height',
    pins,
    start: 0,
    end: height,
    contour: { ...contourCsv(nominal()), center: true },
  },
  rule: { metric: 'peak', low: null, high: 0.3, consecutive: 3, minValid: 95 },
})
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const data = profileSet()
  const path = process.argv[2] ?? 'work/extrusion.zip'
  await writeFile(path, data)
  const e = new Engine()
  const index = await e.index([{ path: 'extrusion.zip', file: new Blob([data]) }])
  const ds = await e.open({ id: 0 })
  const plan = makePlan(ds, { ...ds.defaults, step: 0.1, pitch: 0.15 }, contourScale, profileAction())
  plan.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  await writeFile(new URL('../docs/plans/extrusion.lsw.json', import.meta.url), toJSON(plan))
  await writeFile(new URL('../docs/plans/extrusion.csv', import.meta.url), nominal())
  console.log(
    path,
    data.length,
    index.groups.map(g => g.name),
    ds.format,
  )
}

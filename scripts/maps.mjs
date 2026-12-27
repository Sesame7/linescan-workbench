import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { encode } from 'fast-png'
import { zipSync } from 'fflate'
import { flangeAt, dims, coordinateTIFF } from './map-sample.mjs'
import { Engine } from '../app/data.ts'
import { makePlan } from '../app/plan.ts'
import { defaultSurface } from '../app/surface.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

const { w, h } = dims
const region = { left: 307, top: 155, right: 342, bottom: 200 }
const marks = { x: 17, y: 0, radius: 2.1, depth: 0.8 }
const coverage = ['reference', 'ok', 'pit', 'occluded']
const png = (data, channels) => encode({ width: w, height: h, channels, depth: 8, data })

// The camera simulates machining marks and illumination drift, but carries
// no defect label. Only the registered Z measurements change at the flaw.
function planes(index) {
  const xyz = new Float32Array(w * h * 3),
    rgb = new Uint8Array(w * h * 3),
    truth = new Uint8Array(w * h)
  let pixels = 0
  for (let i = 0; i < w * h; i++) {
    const col = i % w,
      row = Math.floor(i / w)
    const [x, y, z] = flangeAt(col, row)
    const d = Math.hypot(x - marks.x, y - marks.y)
    const tip = index >= 2 && d <= marks.radius
    if (tip) {
      pixels++
      truth[i] = 255
    }
    const p = 3 * i
    const noise = 0.01 * Math.sin(i * 17.302 + index)
    if (index === 3 && d <= marks.radius + 0.5) xyz.fill(NaN, p, p + 3)
    else xyz.set([x, y, z + noise - (tip ? marks.depth : 0)], p)
    if (!Number.isFinite(z)) {
      rgb.set([15, 20, 26], p)
      continue
    }
    const r = Math.hypot(x, y)
    const level = Math.round(
      142 +
        20 * (z + 8 - 0.04 * x + 0.05 * y) +
        6 * Math.sin(7 * r) +
        8 * Math.cos(y / 3) +
        4 * Math.sin(y * 6.77) +
        5 * Math.cos(x * 2 + y + index),
    )
    rgb.set([level - 13, level, Math.min(255, level + 8)], p)
  }
  return { xyz, rgb, truth, pixels }
}
export function pairedMap(index) {
  const { xyz, rgb, truth, pixels } = planes(index)
  const name = String(index).padStart(3, '0')
  return {
    files: {
      ['xyz/' + name + '.tiff']: coordinateTIFF(w, h, xyz),
      ['rgb/' + name + '.png']: png(rgb, 3),
      ['gt/' + name + '.png']: png(truth, 1),
    },
    pixels,
  }
}
// Identical simulated capture to xyz/002.tiff + rgb/002.png, in one PCD file.
export function flangePCD(index = 2) {
  const { xyz, rgb } = planes(index)
  const header = Buffer.from(
    [
      '# .PCD v0.7',
      'VERSION .7',
      'FIELDS x y z rgba',
      'SIZE 4 4 4 4',
      'TYPE F F F U',
      'COUNT 1 1 1 1',
      'WIDTH ' + w,
      'HEIGHT ' + h,
      'VIEWPOINT 0 0 0 1 0 0 0',
      'POINTS ' + w * h,
      'DATA binary',
      '',
    ].join('\n'),
  )
  const data = Buffer.alloc(w * h * 16)
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) {
      data.writeFloatLE(xyz[3 * i + c], i * 16 + c * 4)
      data[16 * i + 14 - c] = rgb[3 * i + c]
    }
    data[16 * i + 15] = 255
  }
  return Buffer.concat([header, data])
}
export function flangeSet() {
  const files = {},
    states = {}
  for (const [i, expected] of coverage.entries()) {
    const { files: items, pixels } = pairedMap(i)
    Object.assign(files, items)
    states[String(i).padStart(3, '0')] = { expected, pixels }
  }
  files['truth.json'] = new TextEncoder().encode(toJSON({ units: 'mm', region, marks, states }))
  return zipSync(files, { level: 0 })
}
export function flangeSuite(ds) {
  const plan = makePlan(
    ds,
    ds.defaults,
    { x: 1, z: 1 },
    {
      kind: 'surface',
      spec: {
        ...defaultSurface(),
        box: region,
        channel: 'height',
        baseline: 'peer',
        tolerance: 0.3,
        minimum: 10,
        peer: { name: '000', dx: 0, dy: 0, radius: 0, reverse: false },
      },
    },
  )
  return suiteOf('法兰对照', [{ name: '密封面凹坑', plan }])
}
export function flatnessPlan(ds) {
  return makePlan(
    ds,
    ds.defaults,
    { x: 1, z: 1 },
    {
      kind: 'flatness',
      spec: {
        // Keep the measurement clear of both ramps on the circular seal.
        box: { left: 310, top: 161, right: 338, bottom: 196 },
        rule: { limit: 0.3, minValid: 95 },
      },
    },
  )
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] === '--pcd') {
    const file = process.argv[3] ?? 'work/flange.pcd'
    const data = flangePCD()
    await writeFile(file, data)
    const e = new Engine()
    await e.index([{ path: 'flange.pcd', file: new Blob([data]) }])
    const ds = await e.open({ id: 0, mode: 'map' })
    const plan = flatnessPlan(ds)
    plan.version = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ).version
    await writeFile(new URL('../docs/plans/flatness-pcd.lsw.json', import.meta.url), toJSON(plan))
    console.log(file, w, h, ds.defaults.height.type)
    process.exit(0)
  }
  const data = flangeSet()
  const file = process.argv[2] ?? 'work/flange-pair.zip'
  await writeFile(file, data)
  const e = new Engine()
  const index = await e.index([{ path: 'flange.zip', file: new Blob([data]) }])
  const ds = await e.open({ id: 1 })
  const suite = flangeSuite(ds)
  suite.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  for (const t of suite.tasks) t.plan.version = suite.version
  const plane = flatnessPlan(ds)
  plane.version = suite.version
  await writeFile(new URL('../docs/plans/flatness.lsw.json', import.meta.url), toJSON(plane))
  await writeFile(new URL('../docs/plans/flange.lsw.json', import.meta.url), toJSON(suite))
  console.log(
    file,
    data.length,
    index.groups.map(g => g.name),
    ds.format,
    ds.coordinates,
  )
}

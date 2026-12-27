import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

export const weldScale = { column: 0.1, pitch: 0.1, z: 1 }
export const weldSpec = () => ({
  tool: 'seam',
  channel: 'height',
  pins: [16, 48, 208, 240],
  seam: { sign: 1, level: 0.2 },
  start: 0,
  end: 1024,
})
export const seamLimits = [
  ['轮廓宽度', 'width', 5.2, 6],
  ['余高', 'height', 1.8, 2.2],
  ['阈上截面积', 'area', 6.2, 7.5],
  ['下凹深度', 'dip', null, 0.25],
  ['凸起段数', 'runs', 1, 1],
  ['中心位置', 'center', 12.2, 13.4],
]
export const weldTruth = {
  '01-standard': {},
  '02-bead': {
    narrow: [64, 111],
    high: [174, 212],
    interrupt: [292, 323],
    notch: [432, 499],
    split: [580, 616],
    shift: [800, 855],
    brief: [997, 997],
  },
  '03-uncertain': { missing: [704, 735], contaminated: [940, 983] },
}

// Cross-sections are defined in mm relative to a tilted flat reference.
// The height channel is independent of the appearance of the grey strip.
export function seamSample(which) {
  const files = {}
  for (const [name, events] of Object.entries(weldTruth)) {
    if (which && which !== name) continue
    const w = 256,
      rows = 256
    for (let f = 0; f < 4; f++) {
      const image = new Uint8Array(w * rows),
        z = new Float32Array(w * rows)
      for (let k = 0; k < rows; k++) {
        const line = f * rows + k
        const event = key => events[key] && line >= events[key][0] && line <= events[key][1]
        const slope = 0.034 * Math.sin(line / 126)
        const norm = Math.hypot(1, slope)
        const offset = Math.round(3 * Math.sin(line / 80)) + (event('shift') ? 13 : 0)
        const width = event('narrow') || event('brief') ? 0.52 : 1
        const crown = event('high') ? 2.65 : event('interrupt') ? 0 : 2
        for (let j = 0; j < w; j++) {
          const x = 0.1 * (j - 128 - offset)
          const trapezoid = Math.max(0, Math.min(1, (3 - Math.abs(x) / width) / 2))
          let h = crown * trapezoid
          if (event('notch')) h -= 0.55 * Math.max(0, 1 - Math.abs(x - 3.7) / 0.45)
          if (event('split')) h *= Math.max(0, Math.min(1, (Math.abs(x) - 0.2) / 0.4))
          if (event('contaminated') && j >= 36 && j < 40) h += 0.9
          z[(rows - 1 - k) * w + j] =
            event('missing') && j >= 108 && j <= 119 ? NaN : 4 + (j - 128) * 0.1 * slope + h * norm
          const pattern =
            2 * Math.sin(0.39 * j) + 2 * Math.cos(0.6 * k + 0.2 * j) + 5 * Math.sin(line / 5)
          image[k * w + j] = Math.round(72 + 55 * h + pattern)
        }
      }
      const key = name + '/track_' + (101 + f)
      const frame = (header, array) =>
        new Uint8Array(Buffer.concat([Buffer.from(header), Buffer.from(array.buffer)]))
      files[key + '_height.pfm'] = frame('Pf\n256 256\n-1.0\n', z)
      files[key + '_gray.pgm'] = frame('P5\n256 256\n255\n', image)
    }
  }
  return files
}

export function seamSuite(ds) {
  return suiteOf(
    '焊缝与凸筋',
    seamLimits.map(([name, metric, low, high]) => ({
      name,
      plan: makePlan(ds, { ...ds.defaults, step: 0.1, pitch: 0.1 }, weldScale, {
        kind: 'series',
        spec: weldSpec(),
        rule: { metric, low, high, minValid: 95, consecutive: 3 },
      }),
    })),
  )
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const data = zipSync(
    { ...seamSample(), 'truth.json': new TextEncoder().encode(toJSON(weldTruth)) },
    { level: 5 },
  )
  const path = process.argv[2] ?? 'work/weld-scenes.zip'
  await writeFile(path, data)
  const e = new Engine()
  const index = await e.index([{ path: 'weld.zip', file: new Blob([data]) }])
  const ds = await e.open({ id: 0 })
  const suite = seamSuite(ds)
  suite.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  for (const t of suite.tasks) t.plan.version = suite.version
  await writeFile(new URL('../docs/plans/weld.lsw.json', import.meta.url), toJSON(suite))
  console.log(
    path,
    data.length,
    index.groups.map(g => g.caption),
  )
}

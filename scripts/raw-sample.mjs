import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Engine } from '../app/data.ts'
import { makePlan } from '../app/plan.ts'
import { toJSON } from '../app/suite.ts'
import { motionSample, motionSize, pulsesAt, samplingCondition } from './motion-sample.mjs'

const { width, rows, frames } = motionSize
export const rawFeedLayout = {
  cols: width,
  format: 'f4',
  mode: 'height',
  little: true,
  skip: 64,
  prefix: 16,
  stride: width * 4 + 24,
  fields: {
    little: false,
    us: true,
    clock: { at: 0, type: 'u8' },
    counter: { at: 8, type: 'u4' },
    encoder: { at: 16 + width * 4, type: 'i4' },
  },
}
// The same variable-speed counterbores as variable-feed.zip. Pixels are
// little-endian and line metadata is big-endian, split across header and trailer.
export function rawFeed() {
  const { skip, prefix, stride } = rawFeedLayout
  const bytes = Buffer.alloc(skip + stride * rows * frames, 0xaa)
  const files = motionSample('01-feed')
  for (let f = 0; f < frames; f++) {
    const pfm = files['01-feed/scan_' + (41 + f) + '_height.pfm']
    for (let i = 0; i < rows; i++) {
      const k = f * rows + i,
        offset = skip + stride * k,
        start = pfm.byteLength - (i + 1) * width * 4
      bytes.writeBigUInt64BE(1728000000000000n + BigInt(200 * k), offset)
      bytes.writeUInt32BE(6000 + k, offset + 8)
      bytes.set(pfm.subarray(start, start + width * 4), offset + prefix)
      bytes.writeInt32BE(8501 + pulsesAt(k), offset + prefix + width * 4)
    }
  }
  return bytes
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const bytes = rawFeed(),
    path = process.argv[2] ?? 'work/variable-feed.raw'
  await writeFile(path, bytes)
  const e = new Engine()
  await e.index([{ path: 'variable-feed.raw', file: new Blob([bytes]) }])
  const ds = await e.open({ id: 0, raw: rawFeedLayout })
  const plan = makePlan(
    ds,
    { ...ds.defaults, pitch: 0.1, step: 0.1 },
    { column: 0.1, z: 1 },
    { kind: 'timing', spec: { ...samplingCondition(), native: 'us' } },
  )
  plan.version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version
  await writeFile(new URL('../docs/plans/raw-feed.lsw.json', import.meta.url), toJSON(plan))
  console.log(path, bytes.length, ds.embedded)
}

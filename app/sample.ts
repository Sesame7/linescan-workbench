import { unzlibSync } from 'fflate'
import { binaryBytes } from './base64.ts'
import { mono, type Raster } from './model.ts'
import type { Entry } from './catalog.ts'

declare const __EXAMPLE__: string
declare const __EXAMPLE_WIDTH__: number
declare const __EXAMPLE_HEIGHT__: number
declare const __EXAMPLE_SIZE__: number
export function example(): { entry: Entry; rasters: Raster[] } {
  if (typeof __EXAMPLE__ === 'undefined' || !__EXAMPLE__) throw Error('此工程需要带车体示例的工作台')
  const compressed = binaryBytes(__EXAMPLE__)
  const width = __EXAMPLE_WIDTH__,
    height = __EXAMPLE_HEIGHT__
  const n = width * height
  const raw = unzlibSync(compressed, { out: new Uint8Array(n * 5) })
  for (let i = width; i < n; i++) raw[i] += raw[i - width]
  const image = mono(raw.slice(0, n), width, height, 'BMP · 抽样', 'image')
  const rasters = [image]
  for (const start of [n, n * 3]) {
    const previous = new Int16Array(width)
    const restored = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const folded = raw[start + i] | (raw[start + n + i] << 8)
      previous[i % width] += (folded >>> 1) ^ -(folded & 1)
      restored[i] = previous[i % width] / 10
    }
    rasters.push(mono(restored, width, height, 'TIFF · 抽样'))
  }
  const source = (key: number, path: string) => ({
    key,
    path,
    size: rasters[key].data.byteLength,
    read: async () => new ArrayBuffer(0),
  })
  const entry: Entry = {
    explicit: true,
    info: {
      id: 0,
      name: '转向架 · 示例',
      path: 'OUT 40–54',
      kind: 'sequence',
      size: __EXAMPLE_SIZE__,
      frames: 1,
      files: 3,
      text: false,
      issues: ['灰度按 5 × 5 缩小，X/R 取同像素有效值并保留一位小数。已校正约 795 行偏移。'],
    },
    slots: [
      {
        number: 1,
        image: source(0, 'OUT 40–54 · 灰度'),
        height: source(1, 'OUT 40–55 · R'),
        x: source(2, 'OUT 40–55 · X'),
      },
    ],
  }
  return { entry, rasters }
}

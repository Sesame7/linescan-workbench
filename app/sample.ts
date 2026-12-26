import { unzlibSync } from 'fflate'
import { mono, type Raster } from './model.ts'
import type { Entry } from './catalog.ts'

declare const __EXAMPLE__: string
declare const __EXAMPLE_WIDTH__: number
declare const __EXAMPLE_HEIGHT__: number
export function example(): { entry: Entry; rasters: Raster[] } {
  const compressed = Uint8Array.from(atob(__EXAMPLE__), c => c.charCodeAt(0))
  const width = __EXAMPLE_WIDTH__,
    height = __EXAMPLE_HEIGHT__
  const n = width * height
  const raw = unzlibSync(compressed, { out: new Uint8Array(n * 5) })
  const image = mono(raw.slice(0, n), width, height, 'BMP · 抽样', 'image')
  const rasters = [image]
  for (const start of [n, n * 3]) {
    const delta = new Int16Array(raw.buffer, start, n)
    const restored = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      if (i % width) delta[i] += delta[i - 1]
      restored[i] = delta[i] / 10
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
      size: compressed.length,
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

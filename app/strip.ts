import { clamp, type Input } from './model.ts'
import type { Selection } from './series-form.ts'
import type { SurfaceSpec } from './surface.ts'

export const stripNames = ['01 基准件', '02 平移件', '03 偏差件', '04 摆动件']
const width = 288,
  lines = 768,
  rows = 128
/** A deterministic, paired scan at 0.1 mm per unit along all axes. The shifts
 * are applied before rasterization. All tests read real PGM/PFM buffers. */
export function stripFiles(only?: number) {
  const files: Input[] = []
  const include = (path: string, header: string, data: ArrayBuffer) => {
    files.push({ path, file: new File([header, data], path) })
  }
  for (const [id, label] of stripNames.entries()) {
    if (only !== undefined && id !== only) continue
    for (let start = 0; start < lines; start += rows) {
      const prefix = label + '_' + String(start / rows + 1).padStart(3, '0')
      const gray = new Uint8Array(width * rows)
      const heights = new DataView(new ArrayBuffer(width * rows * 4))
      for (let j = 0; j < rows; j++) {
        const line = start + j,
          y = line - [0, 7, -5, 0][id]
        const dx = id === 3 ? Math.round(9 * Math.sin((2 * Math.PI * line) / 240)) : [0, 4, -3][id]
        const wide = id === 2 && line >= 180 && line < 220
        const l = wide ? 60 : 64,
          h = width - l
        for (let col = 0; col < width; col++) {
          const x = col - dx
          let z = 15,
            intensity = 20
          if (x >= l && x < h) {
            const u = Math.abs(x - 144)
            const groove = clamp((18 - u) / 4, 0, 1)
            const stamp = Math.min(
              ...[107, 287, 501, 674].map((cy, k) =>
                Math.hypot(x - 190 - (k % 2) * 6, (y - cy) * (k === 2 ? 0.52 : 1)),
              ),
            )
            const recess = clamp((11 - stamp) / 2, 0, 1)
            const rim = clamp(1 - Math.abs(stamp - 12) * 0.7, 0, 1)
            z = 80 - 30 * groove - 18 * recess + 5 * rim
            const grain = ((Math.imul(x * 1171 + y * 37, 1537465777) >>> 23) % 17) - 8
            intensity =
              193 -
              42 * groove -
              55 * recess +
              24 * rim +
              grain +
              7 * Math.sin(x * 0.4) +
              4 * Math.cos(y * 0.021)
            if (u >= 14 && u < 18) intensity += x < 144 ? 23 : -23
            if (x === l || x === h - 1) intensity = 200
            if (id === 2) {
              if (col >= 90 && col < 99 && line >= 324 && line < 336) {
                z -= 12
                intensity -= 53
              }
              if (col >= 102 && col < 107 && line >= 530 && line < 550) {
                z += 9
                intensity += 36
              }
            }
          }
          if (id === 3 && line >= 400 && line < 407) z = NaN
          gray[j * width + col] = Math.round(clamp(intensity, 0, 255))
          heights.setFloat32(4 * ((rows - 1 - j) * width + col), z, true)
        }
      }
      include(prefix + '_gray.pgm', `P5\n${width} ${rows}\n255\n`, gray.buffer)
      include(prefix + '_height.pfm', `Pf\n${width} ${rows}\n-1.0\n`, heights.buffer)
    }
  }
  return files
}
export function stripWidth(): Selection {
  return {
    spec: {
      tool: 'edges',
      channel: 'image',
      pins: [39, 248],
      start: 0,
      end: lines,
      edges: { polarity: 'light', level: 110, contrast: 120 },
    },
    rule: { metric: 'width', low: 15.9, high: 16.1, minValid: 100, consecutive: 4 },
  }
}
export function stripSurface(): SurfaceSpec {
  return {
    box: { left: 84, right: 112, top: 0, bottom: lines },
    channel: 'height',
    baseline: 'profile',
    sign: 'both',
    minimum: 5,
    tolerance: 0.5,
    minValid: 100,
  }
}

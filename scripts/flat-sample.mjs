import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'

// Four independent exposures on a simulated monochrome sensor with column
// gain and offset differences. The part image is never used for calibration.
export function flatSample() {
  const width = 1024,
    height = 256
  const dark = x => 9 + 3 * Math.sin(x / 7)
  const response = x =>
    x === 5
      ? 0
      : x === 8
        ? 300
        : x === 901
          ? 5
          : 135 + 35 * Math.sin(x / 58) + 16 * Math.cos(x / 4) + 9 * Math.sin(1.7 * x)
  let state = 2589
  const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 4294967296
  const image = level => {
    const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
    const data = new Uint8Array(header.length + width * height)
    data.set(header)
    for (let y = 0, k = header.length; y < height; y++)
      for (let x = 0; x < width; x++) {
        const v = dark(x) + response(x) * level(x, y) + 2.5 * (random() + random() - 1)
        data[k++] = Math.max(0, Math.min(255, Math.round(v)))
      }
    return data
  }
  const a = image((x, y) => {
    const r = Math.hypot(x - 230, y - 128)
    const part =
      (r < 76 && r > 56) ||
      (Math.abs(x - 537) < 130 && Math.abs(y - 128) < 49) ||
      Math.hypot(x - 821, y - 128) < 65
    const scratch = Math.abs(x - 535 - 0.45 * (y - 128)) <= 1 && Math.abs(y - 128) < 32
    return scratch ? 0.29 : part ? 0.76 : 0.46
  })
  return {
    'A-part.pgm': a,
    'White.pgm': image(() => 1),
    'Dark.pgm': image(() => 0),
    'Uniform.pgm': image(() => 0.5),
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await writeFile(resolve(process.argv[2] ?? 'work/flat-field.zip'), zipSync(flatSample()), {
    flag: 'wx',
  })
}

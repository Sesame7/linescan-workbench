import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'

/** Independent simulated strips: slow illumination changes, narrow regular ribs,
 * machining marks and irregular dark scratches. Mask the scratch alone. */
export function textureSample() {
  const files = {}
  let seed = 27234
  const noise = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5
  for (let i = 0; i < 12; i++) {
    const w = 320,
      h = 160 + 8 * (i % 3)
    const name = (i < 8 ? 'A_train/' : 'B_test/') + 'strip-' + String(i + 1).padStart(2, '0')
    const header = new TextEncoder().encode(`P5\n${w} ${h}\n255\n`)
    const a = new Uint8Array(header.length + w * h)
    a.set(header)
    const mask = a.slice()
    for (let y = 0, k = header.length; y < h; y++)
      for (let x = 0; x < w; x++, k++) {
        const rim = (x + 13 * i) % 58
        const texture =
          38 * Math.sin(x / 65 + i) +
          12 * Math.cos(y / 34) +
          10 * Math.sin(0.89 * y + 0.08 * x) +
          5 * Math.cos(x / 4) +
          36 * (rim < 7) -
          26 * (rim > 54)
        const left = 50 + ((i * 23) % 65)
        const defect =
          i % 2 === 0 &&
          x > left &&
          x < left + 141 &&
          Math.abs(
            y -
              62 -
              ((i * 13) % 38) -
              Math.cos(x / 11 + i) * 1.5 -
              (i % 4 ? 0.16 : -0.12) * (x - 160) +
              noise(),
          ) < 2.4
        const intensity = 155 + texture + noise() * 9 + noise() * 7 - (defect ? 72 : 0)
        a[k] = Math.min(255, Math.max(0, Math.round(intensity)))
        mask[k] = defect ? 255 : 0
      }
    files[name + '.pgm'] = a
    files[name + '_label.pgm'] = mask
  }
  return files
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await mkdir('work', { recursive: true })
  await writeFile('work/texture-scenes.zip', zipSync(textureSample(), { mtime: new Date(2024, 0, 1) }))
}

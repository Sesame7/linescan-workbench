import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { zlibSync } from 'fflate'

/** Interleaved, three-sample XYZ. The file intentionally uses ordinary TIFF
 * color metadata; a name or an explicit mode supplies the geometric meaning. */
export function coordinateTIFF(
  width,
  height,
  points,
  { bits = 32, little = true, compress = true } = {},
) {
  if (points.length !== 3 * width * height || ![32, 64].includes(bits))
    throw new Error('invalid XYZ map')
  const body = new DataView(new ArrayBuffer((points.length * bits) / 8))
  for (let k = 0; k < points.length; k++) body['setFloat' + bits]((k * bits) / 8, points[k], little)
  const raw = new Uint8Array(body.buffer)
  const pixels = compress ? zlibSync(raw, { level: 4 }) : raw
  const tags = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, [bits, bits, bits]],
    [259, 3, compress ? 8 : 1],
    [262, 3, 2],
    [273, 4, 0],
    [277, 3, 3],
    [278, 4, height],
    [279, 4, pixels.length],
    [284, 3, 1],
    [339, 3, [3, 3, 3]],
  ]
  let at = 14 + 12 * tags.length
  const start = Math.ceil((at + 12) / 8) * 8
  tags[5][2] = start
  const bytes = new Uint8Array(start + pixels.length)
  const view = new DataView(bytes.buffer)
  const w = (i, n) => view.setUint16(i, n, little),
    d = (i, n) => view.setUint32(i, n, little)
  w(0, little ? 0x4949 : 0x4d4d)
  w(2, 42)
  d(4, 8)
  w(8, tags.length)
  for (const [i, [key, type, value]] of tags.entries()) {
    const k = 10 + i * 12
    w(k, key)
    w(k + 2, type)
    d(k + 4, Array.isArray(value) ? value.length : 1)
    if (Array.isArray(value)) {
      d(k + 8, at)
      for (const n of value) {
        w(at, n)
        at += 2
      }
    } else (type === 3 ? w : d)(k + 8, value)
  }
  bytes.set(pixels, start)
  return bytes
}

const w = 480,
  h = 360
export const dims = { w, h }
export function flangeAt(col, line) {
  const u = (col - w / 2) * 0.2,
    v = (line - h / 2) * 0.2
  const x = u + 0.075 * v + 0.4 * Math.sin(v / 10)
  const y = v + 0.03 * u + 1.2 * Math.sin(v / 13)
  const a = Math.abs(x),
    b = Math.abs(y)
  const edge = 8 - Math.hypot(Math.max(a - 33, 0), Math.max(b - 21, 0))
  const stud = Math.hypot(a - 32, b - 20),
    d = Math.hypot(x, y)
  const ring = Math.hypot(a - 31, Math.max(b - 6, 0))
  if (edge < 0 || stud < 3.4 || d < 12 || ring < 2.75) return [NaN, NaN, NaN]
  const ramp = (n, lo, hi) => Math.max(0, Math.min(1, (n - lo) / (hi - lo)))
  let height = -Math.max(0, 1 - edge)
  height += 3.5 * ramp(d, 12, 12.9) * ramp(d, 22, 21)
  height += 1.8 * ramp(stud, 3.4, 4) * ramp(stud, 8, 7.4)
  height -= 0.7 * ramp(ring, 4.6, 4.15)
  return [x, y, -8 + 0.04 * x - 0.05 * y + height]
}

export function flange() {
  const map = new Float32Array(w * h * 3)
  for (let line = 0; line < h; line++)
    for (let col = 0; col < w; col++) map.set(flangeAt(col, line), 3 * (line * w + col))
  return coordinateTIFF(w, h, map)
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const path = process.argv[2] ?? 'work/flange_xyz.tiff'
  const image = flange()
  await writeFile(path, image)
  console.log(path, image.byteLength)
}

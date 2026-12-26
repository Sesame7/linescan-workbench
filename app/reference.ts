import { clamp, type Input } from './model.ts'

// Dimensions in 0.1 mm steps. Render into the same PGM and PFM formats a user can import.
// There is no separate path for the inspector, section tools, cloud or export code.
const cols = 416,
  rows = 64
function rounded(x: number, y: number, halfX: number, halfY: number, r: number) {
  const a = Math.abs(x) - halfX + r,
    b = Math.abs(y) - halfY + r
  return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r
}
const ramp = (x: number) => clamp(x, 0, 1)
function surface(line: number, col: number) {
  const u = line - 768,
    v = col - 208
  const outer = rounded(u, v, 656, 184, 62)
  if (outer >= 0) return col === 0 ? 0.01 + line / 200000 : 0
  let z = 50 * ramp(-outer / 16)
  const boss = rounded(u + 44, v, 330, 116, 36)
  if (boss < 0) {
    z += 40 * ramp(-boss / 16)
    // Transverse half-depth intersections at columns 168 and 248 on the center line.
    const groove = rounded(u + 44, v, 284, 46, 26)
    if (groove < 0) z -= 30 * ramp(-groove / 12)
  }
  const radius = Math.hypot(Math.abs(u) - 512, Math.abs(v) - 78)
  if (radius < 60) z -= 20 * ramp((60 - radius) / 6) + 24 * ramp((34 - radius) / 5)
  const ball = 60 ** 2 - (line - 1140) ** 2 - v * v
  if (ball > 0) z += Math.sqrt(ball)
  return z
}
function texture(line: number, col: number, z: number, grain: number) {
  const u = surface(line - 1, col) - surface(line + 1, col),
    v = surface(line, col - 1) - surface(line, col + 1)
  const shade = (0.55 * u + 0.72 * v + 1.3) / Math.hypot(u, v, 2)
  const metal =
    104 + 0.46 * z + grain * 13 + 4 * Math.sin(col * 2.7 + line * 0.003) + 2 * Math.sin(line / 35)
  const value = z < 1 ? 28 + grain * 5 : metal + 95 * (shade - 0.36)
  return clamp(Math.round(value), 10, 243)
}
export function referenceFiles(): Input[] {
  const source: Input[] = []
  const include = (path: string, header: string, data: ArrayBuffer) => {
    source.push({ path, file: new File([header, data], path) })
  }
  let seed = 673
  let previous: Uint8Array | undefined
  for (let f = 1; f <= 24; f++) {
    const gray = new Uint8Array(cols * rows)
    const heights = new DataView(new ArrayBuffer(cols * rows * 4))
    for (let row = 0; row < rows; row++) {
      const line = (f - 1) * rows + row
      for (let col = 0; col < cols; col++) {
        const z = surface(line, col)
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const value = texture(line, col, z, seed / 4294967296 - 0.5)
        gray[row * cols + col] =
          line >= 340 && line < 350 ? 2 : line >= 1220 && line < 1227 ? 254 : value
        const measured =
          line >= 205 && line < 211 && col >= 8 ? NaN : line >= 1360 && line < 1367 ? z + 12 : z
        heights.setFloat32(((rows - 1 - row) * cols + col) * 4, measured, true)
      }
      if (line >= 330 && line < 333) gray.copyWithin(row * cols, (row - 1) * cols, row * cols)
      if (line >= 832 && line < 864) {
        const original = gray.slice(row * cols, (row + 1) * cols)
        for (let col = 0; col < cols; col++) {
          let sum = 0
          for (let k = -6; k <= 6; k++) sum += original[clamp(col + k, 0, cols - 1)]
          gray[row * cols + col] = Math.round(sum / 13)
        }
      }
    }
    if (f === 22) gray.set(previous!)
    previous = gray
    const prefix = '模拟样件_' + String(f).padStart(2, '0')
    include(prefix + '_gray.pgm', `P5\n${cols} ${rows}\n255\n`, gray.buffer)
    if (f !== 2) include(prefix + '_height.pfm', `Pf\n${cols} ${rows}\n-1.0\n`, heights.buffer)
  }
  return source
}

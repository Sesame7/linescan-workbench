import type { Input } from './model.ts'

/** A fixture with four features in millimetres. The measurement code receives only PLY
 * bytes through the normal decoder. There are no region labels in this file. */
export function gaugeFile(): Input {
  const points: number[] = []
  const theta = (7 * Math.PI) / 180,
    c = Math.cos(theta),
    s = Math.sin(theta)
  let seed = 1193
  const noise = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296 - 0.5
  }
  const add = (x: number, y: number, z: number, shade = 164) => {
    const light = Math.round(shade + noise() * 9 + Math.cos(0.6 * x + 0.3 * y) * 2)
    points.push(180 + c * x - s * z, 90 + y, 32 + s * x + c * z, light - 11, light, light + 6)
  }
  const items = [
    { x: -27, y: 16, w: 36, h: 18, z: 6, rot: -16, r: 0 },
    { x: 17, y: 14, w: 24, h: 14, z: 4, rot: 22, r: 0 },
    { x: 36, y: -15, w: 20, h: 20, z: 10, rot: 0, r: 10 },
    { x: -16, y: -16, w: 32, h: 10, z: -3, rot: 12, r: 5 },
  ].map(f => ({ ...f, c: Math.cos((f.rot * Math.PI) / 180), s: Math.sin((f.rot * Math.PI) / 180) }))
  const inside = (x: number, y: number, f: (typeof items)[number]) => {
    const a = Math.abs(x) - f.w / 2 + f.r,
      b = Math.abs(y) - f.h / 2 + f.r
    return Math.hypot(Math.max(0, a), Math.max(0, b)) + Math.min(Math.max(a, b), 0) - f.r
  }
  // Background with rounded corners, sub-pitch roughness and no hidden floor beneath features.
  for (let j = -100; j <= 100; j++)
    for (let i = -150; i <= 150; i++) {
      const x = i * 0.4,
        y = j * 0.4
      if (Math.hypot(Math.max(0, Math.abs(x) - 54), Math.max(0, Math.abs(y) - 34)) > 6) continue
      if (
        items.some(
          f => inside((x - f.x) * f.c + (y - f.y) * f.s, (y - f.y) * f.c - (x - f.x) * f.s, f) < 0.21,
        )
      )
        continue
      add(x, y, noise() * 0.012, 134)
    }
  for (const f of items) {
    const stamp = (x: number, y: number, z: number, l: number) =>
      add(f.x + x * f.c - y * f.s, f.y + x * f.s + y * f.c, z, l)
    for (let j = 0; j <= Math.round(f.h / 0.4); j++)
      for (let i = 0; i <= Math.round(f.w / 0.4); i++) {
        const x = i * 0.4 - f.w / 2,
          y = j * 0.4 - f.h / 2
        if (inside(x, y, f) < -0.18) stamp(x, y, f.z, f.z > 0 ? 193 : 108)
      }
    const edge = (x: number, y: number) => {
      const n = Math.ceil(Math.abs(f.z) / 0.4)
      for (let k = 1; k <= n; k++) stamp(x, y, (k * f.z) / n, k === n ? 180 : 126)
    }
    if (!f.r) {
      for (let i = 1; i < f.w / 0.4; i++) for (const d of [-1, 1]) edge(i * 0.4 - f.w / 2, (d * f.h) / 2)
      for (let i = 0; i <= f.h / 0.4; i++)
        for (const d of [-1, 1]) edge((d * f.w) / 2, i * 0.4 - f.h / 2)
    } else {
      const a = f.w / 2 - f.r
      for (let i = 0; i < 200; i++) {
        const t = ((i + 0.5) * Math.PI) / 100
        edge(Math.sign(Math.cos(t)) * a + f.r * Math.cos(t), f.r * Math.sin(t))
      }
      if (a) for (let i = 0; i <= (2 * a) / 0.4; i++) for (const d of [-1, 1]) edge(i * 0.4 - a, d * f.r)
    }
  }
  // Isolated returns, separated even from one another.
  for (let i = 0; i < 240; i++)
    add(
      -57 + (i % 24) * 4.9 + noise(),
      -36 + Math.floor(i / 24) * 8 + noise(),
      (i % 3 ? -1 : 1) * (16 + noise() * 6),
      212,
    )
  const n = points.length / 6
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'element vertex ' + n,
    'property double x',
    'property double y',
    'property double z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header',
    '',
  ].join('\n')
  const data = new DataView(new ArrayBuffer(n * 27))
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      data.setFloat64(27 * i + 8 * k, points[i * 6 + k], true)
      data.setUint8(27 * i + 24 + k, points[i * 6 + 3 + k])
    }
  const path = '倾斜样件.ply'
  return { path, file: new File([header, data.buffer], path) }
}

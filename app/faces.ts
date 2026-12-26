import { check, type Points, type Triangles } from './model.ts'
/** Triangles and quads only. An unsupported polygon remains as vertices.
 * Never reuse indices after dropping a non-finite vertex. */
export class Faces {
  private storage: Uint32Array
  private used = 0
  private skipped = 0
  constructor(expected = 0) {
    this.storage = new Uint32Array(3 * Math.max(128, Math.min(expected, 4_000_000)))
  }
  private triangle(a: number, b: number, c: number) {
    if (a === b || a === c || b === c) {
      this.skipped++
      return
    }
    check(this.used < 12_000_000, '网格超过 400 万个三角形')
    if (this.used >= this.storage.length) {
      const data = new Uint32Array(Math.min(12_000_000, this.storage.length * 2))
      data.set(this.storage)
      this.storage = data
    }
    this.storage[this.used++] = a
    this.storage[this.used++] = b
    this.storage[this.used++] = c
  }
  add(ids: number[]) {
    if (ids.length < 3 || ids.length > 4) {
      this.skipped++
      return
    }
    for (const id of ids)
      check(Number.isSafeInteger(id) && id >= 0 && id < 6_000_000, '网格顶点编号无效')
    this.triangle(ids[0], ids[1], ids[2])
    if (ids.length === 4) this.triangle(ids[0], ids[2], ids[3])
  }
  attach(p: Points, edits?: Triangles['edits']) {
    if (!this.used || p.rejected) {
      check(!edits, '含处理值的网格缺少完整几何信息')
      if (this.used || this.skipped) p.note = '没有有效网格面，已保留有限顶点'
      return p
    }
    for (let i = 0; i < this.used; i++) check(this.storage[i] < p.total, '网格顶点编号越界')
    p.mesh = { faces: this.storage.subarray(0, this.used), edits }
    if (this.skipped) p.note = '已跳过 ' + this.skipped + ' 个退化面或多边形'
    return p
  }
}

/** Neutral, two-sided illumination from area-weighted face normals. Spatial
 * coordinates are unscaled doubles even for large world-coordinate offsets. */
export function meshLight(xyz: Float64Array, faces: Uint32Array) {
  const light = new Uint8Array(xyz.length / 3)
  const normals = new Float64Array(xyz.length)
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i] * 3,
      b = faces[i + 1] * 3,
      c = faces[i + 2] * 3
    const x = xyz[b] - xyz[a],
      y = xyz[b + 1] - xyz[a + 1],
      z = xyz[b + 2] - xyz[a + 2]
    const u = xyz[c] - xyz[a],
      v = xyz[c + 1] - xyz[a + 1],
      w = xyz[c + 2] - xyz[a + 2]
    const nx = y * w - z * v,
      ny = z * u - x * w,
      nz = x * v - y * u
    for (let j = 0; j < 3; j++) {
      const k = faces[i + j] * 3
      normals[k] += nx
      normals[k + 1] += ny
      normals[k + 2] += nz
    }
  }
  for (let i = 0; i < light.length; i++) {
    const k = i * 3,
      x = normals[k],
      y = normals[k + 1],
      z = normals[k + 2]
    const m = Math.sqrt(x * x + y * y + z * z)
    light[i] =
      m > 0 && Number.isFinite(m)
        ? Math.round(87 + 101 * Math.abs((-0.46 * x - 0.35 * y + 0.815 * z) / m))
        : 160
  }
  return light
}

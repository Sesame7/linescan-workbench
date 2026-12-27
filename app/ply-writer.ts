import { check, recordAt, type Dataset } from './model.ts'

const sizes = { double: 8, uint: 4, uchar: 1 }
type Field = `${keyof typeof sizes} ${string}`
const coordinates = ['double x', 'double y', 'double z'] as const
export const rgbFields = ['uchar red', 'uchar green', 'uchar blue'] as const
export const pixelFields = ['uint column', 'uint scan_line'] as const
export const rangeFields = [...pixelFields, 'uint height_frame', 'uint height_row'] as const
const triangle = 1 + 3 * 4

/** Little-endian binary PLY. The field list determines both record size
 * and header. One reusable buffer bounds scratch space for large clouds.
 * Blob takes a snapshot of each filled block before it is reused. */
export class PlyWriter {
  private readonly stride: number
  private readonly fields: readonly Field[]
  private readonly data: DataView<ArrayBuffer>
  private readonly parts: Blob[] = []
  private count = 0
  private used = 0
  private end = 0
  constructor(fields: readonly Field[] = [], estimate = 16384) {
    this.fields = [...coordinates, ...fields]
    this.stride = this.fields.reduce((n, key) => n + sizes[key.split(' ')[0] as keyof typeof sizes], 0)
    this.data = new DataView(new ArrayBuffer(this.stride * Math.max(1, Math.min(16384, estimate))))
  }
  private flush() {
    if (this.used) this.parts.push(new Blob([new Uint8Array(this.data.buffer, 0, this.used)]))
    this.end = this.used = 0
  }
  vertex(x: number, y: number, z: number) {
    check(this.used === this.end, 'PLY 顶点字段不完整')
    if (this.used === this.data.byteLength) this.flush()
    this.end += this.stride
    this.count++
    this.data.setFloat64(this.used, x, true)
    this.data.setFloat64(this.used + 8, y, true)
    this.data.setFloat64(this.used + 16, z, true)
    this.used += 24
  }
  double(value: number) {
    this.data.setFloat64(this.used, value, true)
    this.used += 8
  }
  uint(value: number) {
    this.data.setUint32(this.used, value, true)
    this.used += 4
  }
  byte(value: number) {
    this.data.setUint8(this.used++, value)
  }
  rgb(data: ArrayLike<number>, start: number) {
    const p = this.used
    this.data.setUint8(p, data[start])
    this.data.setUint8(p + 1, data[start + 1])
    this.data.setUint8(p + 2, data[start + 2])
    this.used += 3
  }
  source(pixels: Uint32Array, i: number, ds?: Dataset, offset = 0) {
    const line = pixels[2 * i + 1]
    this.uint(pixels[2 * i])
    this.uint(line)
    if (ds) {
      const pos = recordAt(ds, line, offset)
      this.uint(pos.frame)
      this.uint(pos.row)
    }
  }
  finish(comments: string[], faces?: Uint32Array) {
    check(this.used === this.end, 'PLY 顶点字段不完整')
    this.flush()
    if (faces) {
      check(faces.length % 3 === 0, 'PLY 三角面无效')
      const block = Math.floor(this.data.byteLength / triangle) * 3
      const view = this.data
      for (let start = 0; start < faces.length; start += block) {
        const end = Math.min(faces.length, start + block)
        for (let i = start, k = 0; i < end; i += 3, k += triangle) {
          const a = faces[i],
            b = faces[i + 1],
            c = faces[i + 2]
          check(Math.max(a, b, c) < this.count, 'PLY 三角面无效')
          view.setUint8(k, 3)
          view.setInt32(k + 1, a, true)
          view.setInt32(k + 5, b, true)
          view.setInt32(k + 9, c, true)
        }
        this.used = ((end - start) / 3) * triangle
        this.flush()
      }
    }
    const header = [
      'ply',
      'format binary_little_endian 1.0',
      ...comments,
      'element vertex ' + this.count,
      ...this.fields.map(field => 'property ' + field),
      ...(faces ? ['element face ' + faces.length / 3, 'property list uchar int vertex_indices'] : []),
      'end_header',
      '',
    ].join('\n')
    return new Blob([header, ...this.parts], { type: 'application/octet-stream' })
  }
}

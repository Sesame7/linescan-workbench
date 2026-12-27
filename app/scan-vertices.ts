import { check, version } from './model.ts'

/** Acquisition coordinates are retained separately from local point indices.
 * This mapping applies only to untransformed XYZ in millimetres. */
export interface ScanBasis {
  first: number
  rows: number
  lag: number
  sign: 1 | -1
  origin: number
  unit: number
}
export interface ScanTrace {
  basis: ScanBasis
  pixels: Uint32Array
  pulses: Float64Array
}
export function scanRecord(b: ScanBasis, line: number) {
  const i = Math.floor((line + b.lag) / b.rows)
  return { frame: b.first + i, row: line + b.lag - i * b.rows }
}
export const scanTag = 'lsw_encoder'
export const vertexLimit = 2_000_000
export function scanBasis(fields: string[]): ScanBasis {
  const [schema, first, rows, lag, sign, origin, unit] = fields.map(Number)
  check(
    fields.length === 7 &&
      schema === 1 &&
      Number.isSafeInteger(first) &&
      first >= 0 &&
      first <= 1e12 &&
      Number.isSafeInteger(rows) &&
      rows > 0 &&
      rows <= 1e12 &&
      Number.isSafeInteger(lag) &&
      Math.abs(lag) <= 1e6 &&
      (sign === 1 || sign === -1) &&
      Number.isSafeInteger(origin) &&
      unit > 0 &&
      unit < 1e12,
    '编码器点云的坐标定义无效',
  )
  return { first, rows, lag, sign, origin, unit }
}

/** Write bounded blocks while visiting the height rows. No grid allocation,
 * second pass over source files, or sampling budget from the renderer. */
export class ScanPLY {
  private basis: ScanBasis
  private stride: number
  private chunk = new DataView(new ArrayBuffer(0))
  private bytes = 0
  private count = 0
  private blocks: BlobPart[] = []
  constructor(basis: ScanBasis, color = false) {
    this.basis = basis
    this.stride = color ? 55 : 52
  }
  private flush() {
    if (this.bytes) this.blocks.push(new Uint8Array(this.chunk.buffer as ArrayBuffer, 0, this.bytes))
    this.bytes = 0
  }
  add(x: number, y: number, z: number, col: number, line: number, pulse: number, rgb?: Uint8Array) {
    if (this.bytes === this.chunk.byteLength) {
      this.flush()
      this.chunk = new DataView(new ArrayBuffer(this.stride * 16384))
    }
    const d = this.chunk,
      offset = this.bytes
    const { frame, row } = scanRecord(this.basis, line)
    d.setFloat64(offset, x, true)
    d.setFloat64(offset + 8, y, true)
    d.setFloat64(offset + 16, z, true)
    d.setUint32(offset + 24, col, true)
    d.setUint32(offset + 28, line, true)
    d.setFloat64(offset + 32, frame, true)
    d.setUint32(offset + 40, row, true)
    d.setFloat64(offset + 44, pulse, true)
    if (rgb) for (let j = 0; j < 3; j++) d.setUint8(offset + 52 + j, rgb[3 * this.count + j])
    this.bytes += this.stride
    this.count++
  }
  finish() {
    this.flush()
    const { first, rows, lag, sign, origin, unit } = this.basis
    const header = [
      'ply',
      'format binary_little_endian 1.0',
      'comment LineScan Workbench ' + version + ' - XYZ in millimetres',
      'comment ' + scanTag + ' 1 ' + [first, rows, lag, sign, origin, unit].join(' '),
      'comment Y = sign * (source_encoder - first_pulse) * mm_per_pulse',
      'comment column and scan_line are zero based in the original scan',
      'element vertex ' + this.count,
      'property double x',
      'property double y',
      'property double z',
      'property uint column',
      'property uint scan_line',
      'property double height_frame',
      'property uint height_row',
      'property double source_encoder',
      ...(this.stride === 55
        ? ['property uchar red', 'property uchar green', 'property uchar blue']
        : []),
      'end_header',
      '',
    ].join('\n')
    return new Blob([header, ...this.blocks], { type: 'application/octet-stream' })
  }
}

export function filterTrace(s: ScanTrace, ids: Uint32Array): ScanTrace {
  const pixels = new Uint32Array(2 * ids.length)
  const pulses = new Float64Array(ids.length)
  for (let i = 0; i < ids.length; i++) {
    const j = ids[i]
    pixels[2 * i] = s.pixels[2 * j]
    pixels[2 * i + 1] = s.pixels[2 * j + 1]
    pulses[i] = s.pulses[j]
  }
  return { basis: s.basis, pixels, pulses }
}

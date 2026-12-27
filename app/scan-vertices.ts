import { PlyWriter, pixelFields, rgbFields } from './ply-writer.ts'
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
  private writer: PlyWriter
  private count = 0
  constructor(basis: ScanBasis, color = false, intensity = false) {
    this.basis = basis
    this.writer = new PlyWriter([
      ...pixelFields,
      'double height_frame',
      'uint height_row',
      'double source_encoder',
      ...(color ? rgbFields : []),
      ...(intensity ? (['double intensity'] as const) : []),
    ])
  }
  add(
    x: number,
    y: number,
    z: number,
    col: number,
    line: number,
    pulse: number,
    rgb?: Uint8Array,
    intensity?: number,
  ) {
    const { frame, row } = scanRecord(this.basis, line)
    const out = this.writer
    out.vertex(x, y, z)
    out.uint(col)
    out.uint(line)
    out.double(frame)
    out.uint(row)
    out.double(pulse)
    if (rgb) out.rgb(rgb, 3 * this.count)
    if (intensity !== undefined) out.double(intensity)
    this.count++
  }
  finish() {
    const { first, rows, lag, sign, origin, unit } = this.basis
    return this.writer.finish([
      'comment LineScan Workbench ' + version + ' - XYZ in millimetres',
      'comment ' + scanTag + ' 1 ' + [first, rows, lag, sign, origin, unit].join(' '),
      'comment Y = sign * (source_encoder - first_pulse) * mm_per_pulse',
      'comment column and scan_line are zero based in the original scan',
    ])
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

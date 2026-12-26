import type { LineHeader, SensorRow } from './line-stream.ts'
import { colorTable } from './palette.ts'
import { clamp } from './model.ts'

const width = 768
const maxCols = 320
const colors = colorTable('lagoon')
interface Lane {
  data: Float64Array
  ctx: CanvasRenderingContext2D
  pixels: ImageData
  lo: number
  hi: number
}
const lane = (canvas: HTMLCanvasElement, h: number): Lane => {
  canvas.width = width
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  return {
    data: new Float64Array(width * h),
    ctx,
    pixels: ctx.createImageData(width, h),
    lo: Infinity,
    hi: -Infinity,
  }
}
/** Only retain the newest screenful, never the input arrays. The device
 * sequence, not the number of received rows, advances the time axis. */
export class LineView {
  private header: LineHeader
  private image?: Lane
  private depth?: Lane
  private rows: number
  private serial = new Float64Array(width).fill(-1)
  private positions: Uint16Array
  constructor(header: LineHeader, image: HTMLCanvasElement, height: HTMLCanvasElement) {
    this.header = header
    this.rows = Math.min(maxCols, header.columns)
    this.positions = Uint16Array.from({ length: this.rows }, (_, i) =>
      Math.floor(((i + 0.5) * header.columns) / this.rows),
    )
    if (header.image) this.image = lane(image, this.rows)
    if (header.height) this.depth = lane(height, this.rows)
    image.parentElement!.hidden = !header.image
    height.parentElement!.hidden = !header.height
  }
  push(row: SensorRow) {
    const i = row.seq - this.header.first,
      k = i % width
    this.serial[k] = i
    const z = this.depth,
      gray = this.image
    for (let y = 0; y < this.rows; y++) {
      const x = this.positions[y],
        at = k + y * width
      if (gray) gray.data[at] = row.image?.[x] ?? NaN
      if (z) {
        const v = this.header.x && row.x?.[x] == null ? NaN : (row.height?.[x] ?? NaN)
        z.data[at] = v
        if (Number.isFinite(v)) {
          if (v < z.lo) z.lo = v
          if (v > z.hi) z.hi = v
        }
      }
    }
  }
  draw(span: number) {
    for (const a of [this.image, this.depth]) {
      if (!a) continue
      const { data, pixels, ctx } = a
      const lut = pixels.data
      const gray = a === this.image
      const first = Math.max(0, span - width)
      const high = gray ? (this.header.image === 16 ? 65535 : 255) : a.hi
      const low = gray ? 0 : a.lo
      const factor = 255 / (high - low || 1)
      for (let x = 0; x < width; x++) {
        const index = first + x
        const col = index % width
        const gap = index < span && this.serial[col] !== index
        for (let y = 0, k = x * 4; y < this.rows; y++, k += width * 4) {
          const scalar = data[col + width * y]
          if (index >= span) {
            lut[k] = 12
            lut[k + 1] = 24
            lut[k + 2] = 33
          } else if (gap) {
            lut[k] = 242
            lut[k + 1] = 125
            lut[k + 2] = 77
          } else if (!Number.isFinite(scalar)) {
            lut[k] = 28
            lut[k + 1] = 43
            lut[k + 2] = 52
          } else {
            const pos = high === low ? 127 : clamp(Math.round((scalar - low) * factor), 0, 255)
            if (gray) lut[k] = lut[k + 1] = lut[k + 2] = pos
            else {
              lut[k] = colors[3 * pos]
              lut[k + 1] = colors[3 * pos + 1]
              lut[k + 2] = colors[3 * pos + 2]
            }
          }
          lut[k + 3] = 255
        }
      }
      ctx.putImageData(pixels, 0, 0)
      if (span < width) {
        ctx.fillStyle = '#5ee1c6'
        ctx.fillRect(span, 0, 1, this.rows)
      }
    }
  }
}

import { encode } from 'fast-png'
import type { Engine } from './data.ts'
import {
  clamp,
  lineCount,
  quantiles,
  recordAt,
  type Bounds,
  type Options,
  type Scalar,
} from './model.ts'
import { colorTable } from './palette.ts'
import { readWindow } from './window.ts'
import type { Summary } from './suite.ts'
import type { Settings } from './scale.ts'

export type ChannelImage = {
  channel: Scalar
  frame: number
  row: number
  png: Uint8Array
  low: number
  high: number
  valid: number
  at?: number
}
export type ReportImage = { box: Bounds; second?: Bounds; images: ChannelImage[]; incomplete: boolean }
const width = 256,
  height = 144
const palette = colorTable('lagoon')

// Keep acquisition order and native pixels. Use the same reader as the checks,
// including the height lag, X coordinate validity, skipped lines and zero policy.
async function capture(
  e: Engine,
  photo: ReportImage,
  channel: Scalar,
  settings: Options,
  line: number,
  col?: number,
): Promise<ChannelImage> {
  const { box, second } = photo
  const read = (b: Bounds) => readWindow(e, b, channel, settings, { limit: width * height })
  const region = await read(box)
  const h = region.height,
    w = second ? width : region.width
  const data = second ? new Float64Array(w * h) : region.data
  let valid = region.valid
  if (second) {
    const other = await read(second)
    valid += other.valid
    for (let i = 0; i < h; i++) {
      const j = i * region.width
      data.set(region.data.subarray(j, j + region.width), i * w)
      data.set(other.data.subarray(j, j + region.width), i * w + region.width)
    }
  }
  const values: number[] = []
  for (const v of data) if (Number.isFinite(v)) values.push(v)
  const { low, high } = quantiles(values)
  const gray = channel === 'image'
  const colors = new Uint8Array(3 * data.length)
  for (let i = 0; i < data.length; i++) {
    const k = 3 * i,
      v = data[i]
    if (!Number.isFinite(v)) {
      // Separate missing samples from both dark imagery and the height palette.
      const hatch = ((i % w) + Math.floor(i / w)) % 8 < 3
      colors[k] = hatch ? 138 : 194
      colors[k + 1] = hatch ? 146 : 202
      colors[k + 2] = hatch ? 155 : 211
    } else {
      const q = clamp(Math.round((255 * (v - low)) / (high - low)), 0, 255)
      if (gray) colors[k] = colors[k + 1] = colors[k + 2] = q
      else {
        colors[k] = palette[3 * q]
        colors[k + 1] = palette[3 * q + 1]
        colors[k + 2] = palette[3 * q + 2]
      }
    }
  }
  const at = col === undefined ? undefined : data[(line - box.top) * w + col - box.left]
  const { frame, row } = recordAt(e.active, line, gray ? 0 : settings.offset)
  return {
    channel,
    frame,
    row,
    low,
    high,
    valid,
    at: Number.isFinite(at) ? at : undefined,
    png: encode({ width: w, height: h, channels: 3, depth: 8, data: colors }),
  }
}

export async function reportImage(e: Engine, opts: Settings, r: Summary, remaining: number) {
  const ds = e.active
  if (r.status !== 'over' && r.status !== 'review') return
  if (ds.kind === 'points' || ds.kind === 'profile' || r.line === undefined)
    return 'unavailable' as const
  if (remaining <= 0) return 'limit' as const
  const lines = lineCount(ds),
    line = Math.round(r.line),
    col = r.col === undefined ? undefined : Math.round(r.col)
  if (
    !Number.isSafeInteger(line) ||
    line < 0 ||
    line >= lines ||
    (col !== undefined && (!Number.isSafeInteger(col) || col < 0 || col >= ds.cols))
  )
    return 'unavailable' as const
  const h = Math.min(lines, height),
    top = clamp(line - Math.floor(h / 2), 0, lines - h)
  const crop = (x: number, w: number) => {
    const left = clamp(Math.round(x) - Math.floor(w / 2), 0, ds.cols - w)
    return { left, top, right: left + w, bottom: top + h }
  }
  const photo: ReportImage = {
    box: crop(col ?? ds.cols / 2, Math.min(ds.cols, width)),
    images: [],
    incomplete: false,
  }
  const edges = r.edgeColumns
  // A wide part can have thousands of columns between its edges. Read only the
  // two ends, on a shared scale. No interpolated or synthetic gap pixels.
  if (edges && ds.cols > width && edges[1] - edges[0] > width - 24) {
    photo.box = crop(edges[0], width / 2)
    photo.second = crop(edges[1], width / 2)
  }
  const settings = { ...ds.defaults, ...opts }
  for (const channel of ['image', 'height'] as const) {
    if (!ds.defaults[channel]) continue
    try {
      photo.images.push(
        await capture(e, photo, channel, settings, line, r.centerOnly || edges ? undefined : col),
      )
    } catch {
      // A missing companion channel must never replace a measurement or its verdict.
      photo.incomplete = true
    }
  }
  if (!photo.images.length) return 'unavailable' as const
  return photo
}

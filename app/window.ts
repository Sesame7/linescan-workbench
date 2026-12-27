import { readSection, whiteOf } from './raster.ts'
import type { Engine } from './data.ts'
import {
  check,
  lineCount,
  sourceAt,
  rowsForFrame,
  type Bounds,
  type Dataset,
  type Options,
  type Scalar,
  type Section,
} from './model.ts'

export type Progress = (done: number, total: number) => void
export const areaSize = (box: Bounds) => (box.right - box.left) * (box.bottom - box.top)
export function checkedBox(ds: Dataset, box: Bounds, limit = Infinity) {
  check(box && typeof box === 'object', '缺少检测范围')
  const { left, right, top, bottom } = box
  check(
    [left, right, top, bottom].every(Number.isSafeInteger) &&
      left >= 0 &&
      right <= ds.cols &&
      left < right &&
      top >= 0 &&
      bottom <= lineCount(ds) &&
      bottom > top,
    '选区超出当前数据',
  )
  check(
    areaSize(box) <= limit,
    '选区超过 ' + (limit / 10000).toLocaleString('en-US') + ' 万像素，请缩小范围',
  )
  return { left, right, top, bottom }
}

export function pace(progress?: Progress) {
  let last = performance.now(),
    percent = 0
  return async (ratio: number, force = false) => {
    if (!progress || (!force && performance.now() - last < 32)) return
    await new Promise<void>(r => setTimeout(r, 0))
    percent = Math.max(percent, Math.min(100, Math.floor(ratio * 100)))
    progress(percent, 100)
    last = performance.now()
  }
}
export type Pace = ReturnType<typeof pace>
export interface WindowData {
  box: Bounds
  width: number
  height: number
  data: Float64Array
  x?: Float64Array
  missingLines: number
  valid: number
}
/** Full-resolution sensor order. NaN is the only in-memory marker for a rejected
 * sample. No screen colors, substituted heights or view orientation enter here. */
export async function readWindow(
  engine: Engine,
  box: Bounds,
  channel: Scalar,
  settings: Options,
  options: {
    limit: number
    coordinates?: boolean
    mono?: boolean
    tick?: Pace
    from?: number
    to?: number
  },
): Promise<WindowData> {
  const ds = engine.active
  check((channel === 'height' || channel === 'image') && ds.defaults[channel], '缺少所需通道')
  const { limit, coordinates = false, tick = pace(), from = 0, to = 1 } = options
  const { left, right, top, bottom } = checkedBox(ds, box, limit)
  const width = right - left,
    height = bottom - top,
    n = width * height
  const depth = channel === 'height'
  const data = new Float64Array(n).fill(NaN)
  const x = coordinates && depth && (ds.paired || ds.axis) ? new Float64Array(n).fill(NaN) : undefined
  const rowData: Section = {
    line: top,
    channel,
    values: new Float64Array(width),
    valid: new Uint8Array(width),
    x: x ? new Float64Array(width) : undefined,
  }
  let line = top,
    missingLines = 0,
    valid = 0
  while (line < bottom) {
    const { frame, row } = sourceAt(ds, line, depth ? settings.offset : 0)
    const stop = Math.min(bottom, line + rowsForFrame(ds, frame) - row)
    const r = await engine.layer(frame, channel)
    if (r && options.mono)
      check(
        r.channels === 1 &&
          !r.inverted &&
          r.format === ds.defaults.image?.type &&
          whiteOf(r) === ds.imageWhite,
        '参考图要求单通道、正向光度且编码一致',
      )
    const coord = depth && ds.paired ? await engine.layer(frame, 'x') : undefined
    if (!r || (depth && ((ds.paired && !coord) || (ds.axis && !r.axis)))) {
      missingLines += stop - line
      line = stop
    } else {
      for (let y = row; line < stop; line++, y++) {
        rowData.line = line
        readSection(ds, settings, r, coord, y, left, rowData)
        const start = (line - top) * width
        for (let j = 0; j < width; j++) {
          if (!rowData.valid[j]) continue
          data[start + j] = rowData.values[j]
          if (x) x[start + j] = rowData.x![j]
          valid++
        }
        if ((line & 31) === 31) await tick(from + ((to - from) * (line - top)) / height)
      }
    }
    await tick(from + ((to - from) * (line - top)) / height)
  }
  return { box, width, height, data, x, missingLines, valid }
}

/** In-place selection. Median of an even number is the midpoint of the two
 * central values; entries after size are scratch space and ignored. */
export function median(a: Float64Array, size = a.length) {
  if (!size) return NaN
  const mid = size >> 1
  let low = 0,
    high = size - 1
  let budget = 2 * Math.ceil(Math.log2(size + 1)) + 2
  while (low < high) {
    if (--budget === 0) {
      a.subarray(low, high + 1).sort()
      break
    }
    const pivot = a[(low + high) >>> 1]
    let i = low,
      j = high
    while (i <= j) {
      while (a[i] < pivot) i++
      while (a[j] > pivot) j--
      if (i <= j) {
        const t = a[i]
        a[i++] = a[j]
        a[j--] = t
      }
    }
    if (mid <= j) high = j
    else if (mid >= i) low = i
    else break
  }
  if (size % 2) return a[mid]
  let prev = -Infinity
  for (let i = 0; i < mid; i++) prev = Math.max(prev, a[i])
  return prev / 2 + a[mid] / 2
}

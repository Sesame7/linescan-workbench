import {
  check,
  sourceAt,
  lineCount,
  type Methods,
  type Region,
  type Dataset,
  type Bounds,
} from './model.ts'
import { channelAt, validAt } from './raster.ts'
import type { Engine } from './data.ts'

export const BANDS = [40, 70, 105, 135, 165, 195, 225, 255, 290, 330, 360, 380].map(c => 1000 + 4 * c)
export function grille(ds: Dataset, side: 'left' | 'right', center: number): Bounds | undefined {
  if (
    !['out', 'in'].includes(ds.presets) ||
    ds.cols !== 4096 ||
    ds.rows !== 950 ||
    ds.solo != null ||
    !ds.defaults.image
  )
    return
  const out = ds.presets === 'out'
  const [left, right] = out
    ? side === 'left'
      ? [2150, 5805]
      : [6230, 9860]
    : side === 'left'
      ? [2075, 5775]
      : [6190, 9815]
  const base = ((out ? 94 : 90) - ds.first) * ds.rows
  const top = out ? base + left : base - right,
    bottom = out ? base + right : base - left
  if (top < 0 || bottom > lineCount(ds)) return
  return { left: center - 40, right: center + 41, top, bottom }
}
export interface Peaks {
  pitch: number
  main: number[]
  weak: number[]
  score: number
}
/** Compare consecutive main peaks only. Weak boundary candidates do not anchor a spacing. */
export function peakGaps(peaks: Peaks, nominal: number | null = null, tolerance = 15) {
  const { main } = peaks
  const pitch = nominal ?? peaks.pitch
  return main.slice(1).map((to, i) => {
    const from = main[i],
      gap = to - from
    const deviation = (100 * (gap - pitch)) / pitch
    return {
      from,
      to,
      gap,
      deviation,
      review:
        main.length >= 3 &&
        Math.abs(gap - pitch) > Math.max(nominal === null ? 1 : 0, (tolerance / 100) * pitch) + 1e-10,
    }
  })
}
function percentile(sorted: number[], q: number) {
  const x = (sorted.length - 1) * q,
    i = Math.floor(x)
  return sorted[i] + (sorted[Math.ceil(x)] - sorted[i]) * (x - i)
}
function maxima(data: Float64Array) {
  const out: number[] = []
  for (let i = 1; i < data.length - 1; i++)
    if (data[i] > data[i - 1] && data[i] >= data[i + 1]) out.push(i)
  return out
}
// Mirror the Gaussian blur, period estimate and edge rule of tools/analyze.py.
// The expected count is deliberately not an input. Weak border peaks remain inspectable.
export function findPeaks(signal: Float64Array): Peaks | undefined {
  const n = signal.length
  if (n < 64 || n > 12000 || signal.some(v => !Number.isFinite(v))) return
  const g = new Float64Array(n)
  const weights = Float64Array.from({ length: 31 }, (_, i) => Math.exp(-((i - 15) ** 2) / 50))
  const norm = weights.reduce((a, b) => a + b, 0)
  let mean = 0
  for (let i = 0; i < n; i++) {
    for (let j = -15; j <= 15; j++) {
      const k = i + j
      g[i] += signal[k < 0 ? -k : k >= n ? 2 * n - 2 - k : k] * weights[j + 15]
    }
    g[i] /= norm
    mean += g[i]
  }
  mean /= n
  const sorted = Array.from(g).sort((a, b) => a - b)
  if (sorted.at(-1)! - sorted[0] < 1e-5) return
  const ac = new Float64Array(Math.floor(n / 4))
  for (let d = 0; d < ac.length; d++) {
    let sum = 0
    for (let i = d; i < n; i++) sum += (g[i] - mean) * (g[i - d] - mean)
    ac[d] = sum
  }
  const pitch = maxima(ac).sort((a, b) => ac[b] - ac[a])[0]
  if (!pitch || ac[pitch] < 0.28 * ac[0]) return
  const lo = percentile(sorted, 0.1),
    hi = percentile(sorted, 0.95)
  const candidates = maxima(g)
    .filter(i => g[i] > lo + 0.53 * (hi - lo))
    .sort((a, b) => g[b] - g[a])
  const ids: number[] = []
  for (const i of candidates) if (ids.every(j => Math.abs(j - i) > 0.68 * pitch)) ids.push(i)
  if (ids.length < 3) return
  const threshold = 0.8 * percentile(ids.map(i => g[i]).reverse(), 0.5)
  const main: number[] = [],
    weak: number[] = []
  for (const i of ids.sort((a, b) => a - b)) {
    if (Math.min(i, n - 1 - i) < 0.5 * pitch && g[i] < threshold) weak.push(i)
    else main.push(i)
  }
  return { pitch, main, weak, score: ac[pitch] / ac[0] }
}
/** Evaluate the fraction of usable samples per original scan line, including entirely missing frames. */
export function coverage(region: Region, threshold: number) {
  check(region.along && region.channel === 'height', '有效率需要逐行的高度统计')
  check(Number.isFinite(threshold) && threshold >= 0 && threshold <= 100, '有效率阈值应在 0 到 100 之间')
  const { counts, box, reversed } = region
  const width = box.right - box.left
  const values = Float64Array.from(counts, v => (100 * v) / width)
  let below = 0,
    longest = 0,
    start = -1,
    where = -1
  const ranges: [number, number][] = []
  for (let i = 0; i <= counts.length; i++) {
    if (i < counts.length && values[i] < threshold) {
      if (start === -1) start = i
      below++
    } else if (start >= 0) {
      const from = reversed ? box.bottom - i : box.top + start
      const to = from + i - start
      if (i - start > longest) {
        longest = i - start
        where = from
      }
      ranges.push([from, to])
      start = -1
    }
  }
  return { values, threshold, below, longest, where, ranges }
}
export type Coverage = ReturnType<typeof coverage>
export const regionPosition = (r: Pick<Region, 'along' | 'reversed' | 'box'>, k: number) => {
  const { box, along, reversed } = r
  return {
    line: along ? (reversed ? box.bottom - 1 - k : box.top + k) : Math.floor((box.top + box.bottom) / 2),
    col: along ? Math.floor((box.left + box.right) / 2) : box.left + k,
  }
}
export async function getRegion(engine: Engine, request: Methods['region']['args']): Promise<Region> {
  const { channel, box, settings, sampleBand } = request
  const ds = engine.active
  const { top, bottom, left, right } = box
  const lag = channel === 'height' ? settings.offset : 0
  const along = (request.along ?? settings.scan) || sampleBand || !!request.byLine
  const reversed = along && settings.reverse
  check(
    top >= 0 && bottom > top && bottom <= lineCount(ds) && left >= 0 && right > left && right <= ds.cols,
    '选区超出原始数据',
  )
  const stride = sampleBand ? 4 : 1
  const total = (bottom - top) * Math.ceil((right - left) / stride)
  const count = along ? bottom - top : right - left
  check(total <= 50_000_000 && count <= 500000, '请缩小选区后再分析')
  const data = new Float64Array(count),
    counts = new Uint32Array(count)
  let min = Infinity,
    max = -Infinity,
    valid = 0,
    mean = 0,
    m2 = 0
  const first = sourceAt(ds, top, lag).frame,
    last = sourceAt(ds, bottom - 1, lag).frame
  for (let frame = first; frame <= last; frame++) {
    const r = await engine.layer(frame, channel)
    if (!r) continue
    const x = channel === 'height' ? await engine.layer(frame, 'x') : undefined
    const start = (frame - ds.first) * ds.rows - lag
    for (let y = Math.max(start, top); y < Math.min(bottom, start + r.height); y++) {
      const pos = reversed ? bottom - 1 - y : y - top
      const band: number[] = []
      for (let col = left; col < right; col += stride) {
        const k = (y - start) * ds.cols + col
        if (channel === 'height' && !validAt(r, x, k, settings, ds)) continue
        const base = k * r.channels
        const value =
          r.channels < 3
            ? channelAt(r, k)
            : 0.2126 * r.data[base] + 0.7152 * r.data[base + 1] + 0.0722 * r.data[base + 2]
        if (
          !Number.isFinite(value) ||
          value === r.invalid ||
          (r.mask && !r.mask[k]) ||
          (r.channels % 2 === 0 && !r.data[base + r.channels - 1])
        )
          continue
        const i = along ? pos : col - left
        if (sampleBand) band.push(value)
        else data[i] += value
        counts[i]++
        if (value < min) min = value
        if (value > max) max = value
        const delta = value - mean
        mean += delta / ++valid
        m2 += delta * (value - mean)
      }
      if (band.length)
        data[pos] = percentile(
          band.sort((a, b) => a - b),
          0.5,
        )
    }
  }
  for (let i = 0; i < count; i++) {
    if (!counts[i]) data[i] = NaN
    else if (!sampleBand) data[i] /= counts[i]
  }
  if (!valid) min = max = mean = NaN
  return {
    box,
    channel,
    along,
    reversed,
    data,
    counts,
    min,
    max,
    mean,
    deviation: Math.sqrt(m2 / valid),
    total,
    valid,
  }
}

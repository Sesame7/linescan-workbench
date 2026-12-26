import type { Engine } from './data.ts'
import { check, rangeOK, sourceAt, type Options, type Scalar } from './model.ts'
import type { Pace } from './window.ts'

export interface BandMap {
  n: number
  bands: number
  means: Float64Array
  density: Float32Array
  range: number
}
/** Alignment is an image-space diagnostic. Use raw R even when X is absent.
 * Never sample through missing frames, outside stream rows or alpha holes. */
export async function bandMap(
  engine: Engine,
  settings: Options,
  channel: Scalar,
  start: number,
  n: number,
  left: number,
  right: number,
  bands: number,
  tick: Pace,
  from: number,
  to: number,
): Promise<BandMap> {
  const ds = engine.active,
    depth = channel === 'height'
  const means = new Float64Array(n * bands).fill(NaN),
    density = new Float32Array(n * bands).fill(NaN)
  const width = (right - left) / bands,
    jump = Math.max(1, Math.floor(width / 24))
  const edges = Array.from({ length: bands + 1 }, (_, i) => Math.floor(left + width * i))
  for (let i = 0; i < n; ) {
    const { frame, row } = sourceAt(ds, start + i)
    const last = Math.min(n, i + ds.rows - row)
    const r = await engine.layer(frame, channel)
    if (!r) {
      i = last
      continue
    }
    const { data, channels: c, mask } = r
    for (let y = row; i < last; y++, i++) {
      if (y >= r.height) continue
      let rowCount = 0
      for (let j = 0; j < bands; j++) {
        const a = y * ds.cols + edges[j],
          b = y * ds.cols + edges[j + 1]
        let hits = 0,
          sum = 0
        for (let k = a; k < b; k += jump) {
          const at = k * c
          if ((mask && !mask[k]) || (c % 2 === 0 && !data[at + c - 1])) continue
          const v = c >= 3 ? 0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2] : data[at]
          if (v === r.invalid || !(depth ? rangeOK(v, settings) : Number.isFinite(v))) continue
          hits++
          sum += v
        }
        const id = i * bands + j
        density[id] = hits / Math.ceil((b - a) / jump)
        rowCount += hits
        if (hits) means[id] = sum / hits
      }
      if (!rowCount) density.fill(NaN, i * bands, (i + 1) * bands)
      if ((i & 255) === 0) await tick(from + ((to - from) * i) / n)
    }
    await tick(from + ((to - from) * i) / n)
  }
  const st = ds.defaults[channel]!
  const range =
    depth && settings.floor !== null && settings.ceiling !== null
      ? settings.ceiling - settings.floor
      : st.high - st.low
  check(range >= 0 && Number.isFinite(range), '通道范围无效')
  return { means, density, n, bands, range }
}
/** Adjacent box filters along the line direction suppress sensor noise.
 * Contrast polarity can be inverted between reflectance and depth. Also use
 * boundary evidence from changes in valid height coverage within a band. */
export function features(a: BandMap, blur: number, depth: boolean) {
  const { means, density, n, bands, range } = a
  const output = new Float32Array(means.length).fill(NaN)
  const scale = range > 0 ? 1 / range : 1
  const sums = new Float64Array(n + 1),
    weights = new Float64Array(n + 1),
    missing = new Uint32Array(n + 1)
  for (let j = 0; j < bands; j++) {
    let first = 0
    for (let k = j; k < means.length; k += bands)
      if (Number.isFinite(means[k])) {
        first = means[k]
        break
      }
    let mean = 0,
      m = 0
    for (let y = 0; y < n; y++) {
      const k = y * bands + j
      const w = density[k] || 0
      weights[y + 1] = weights[y] + w
      missing[y + 1] = missing[y] + Number(!Number.isFinite(density[k]))
      sums[y + 1] = sums[y] + (w ? (means[k] - first) * scale * w : 0)
    }
    for (let y = blur; y <= n - blur; y++) {
      if (missing[y + blur] !== missing[y - blur]) continue
      const u = weights[y] - weights[y - blur],
        v = weights[y + blur] - weights[y]
      if (!depth && (u < 0.5 * blur || v < 0.5 * blur)) continue
      const d =
        u > 0.12 * blur && v > 0.12 * blur
          ? Math.abs((sums[y] - sums[y - blur]) / u - (sums[y + blur] - sums[y]) / v)
          : 0
      const value = Math.min(1, d * 10 + (depth ? (3.5 * Math.abs(v - u)) / blur : 0))
      const k = y * bands + j
      output[k] = value
      m++
      mean += (value - mean) / m
    }
    for (let y = 0; y < n; y++) output[y * bands + j] -= mean
  }
  return output
}

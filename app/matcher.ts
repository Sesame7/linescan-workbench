import { check, clamp, type Bounds } from './model.ts'
import type { WindowData, Pace } from './window.ts'

/** Equal-area block means, quantised relative to the patch's own contrast.
 * A plan can therefore recognise a part in a different file without the original.
 * These descriptors still disclose approximate shape. */
export interface Template {
  width: number
  height: number
  values: (number | null)[]
}
const grid = (n: number) => Math.min(12, Math.floor(n / 2))
const edge = (n: number, k: number) => Math.round((n * k) / grid(n))
const cells = (w: number, h: number) => grid(w) * grid(h)
// Each stored mean is within half a step of an exact value. With at
// most 144 cells and contrast normalised to 2047, this can lower a
// self-match by ~4.3e-6. Compare integer scores at a common resolution.
const precision = 100_000
const maximum = 2047
export const limitMatches = 500
export function checkSize(width: number, height: number) {
  check(
    [width, height].every(n => Number.isSafeInteger(n) && n >= 8 && n <= 1024),
    '模板宽高需在 8 到 1024 像素之间',
  )
}
export function checkedTemplate(data: Template) {
  check(data && typeof data === 'object', '请先提取模板')
  const { width, height, values } = data
  checkSize(width, height)
  const n = cells(width, height)
  check(Array.isArray(values) && values.length === n, '模板分区数不符')
  let count = 0,
    min = Infinity,
    max = -Infinity
  for (const v of values) {
    if (v === null) continue
    check(Number.isSafeInteger(v) && Math.abs(v) <= maximum, '模板特征无效')
    min = Math.min(min, v)
    max = Math.max(max, v)
    count++
  }
  check(count >= 0.9 * n, '模板有效分区少于 90%')
  check(min < 0 && max > 0 && Math.max(max, -min) === maximum, '模板对比度不足')
  return { width, height, values: values.slice() }
}

// Column-interleaved range finders can return one sample every two or three
// columns. This coverage map never substitutes a value in the measurement.
export function columnSupport({ width, data }: WindowData) {
  const present = new Uint8Array(data.length)
  for (let i = 0; i < data.length; i++)
    if (Number.isFinite(data[i])) {
      present[i] = 1
      if (i % width) present[i - 1] = 1
      if ((i + 1) % width) present[i + 1] = 1
    }
  return present
}
export const covers = (raw: number, support: number, total: number) =>
  10 * raw >= 3 * total && 5 * support >= 4 * total
export function describePatch(a: WindowData, spread = false): Template {
  const { width, height, data } = a
  const support = spread ? columnSupport(a) : undefined
  checkSize(width, height)
  const values: (number | null)[] = []
  const ref = data.find(Number.isFinite) ?? 0
  let center = 0,
    count = 0
  for (let y = 0; y < grid(height); y++)
    for (let x = 0; x < grid(width); x++) {
      const x0 = edge(width, x),
        x1 = edge(width, x + 1),
        y0 = edge(height, y),
        y1 = edge(height, y + 1)
      let sum = 0,
        n = 0,
        covered = 0
      for (let j = y0; j < y1; j++)
        for (let i = x0; i < x1; i++) {
          const v = data[j * width + i]
          if (support) covered += support[j * width + i]
          if (Number.isFinite(v)) {
            sum += v - ref
            n++
          }
        }
      if (!covers(n, support ? covered : n, (x1 - x0) * (y1 - y0))) values.push(null)
      else {
        const avg = sum / n
        values.push(avg)
        center += (avg - center) / ++count
      }
    }
  check(count >= 0.9 * values.length, '模板有效分区少于 90%')
  const scale = Math.max(...values.map(v => (v === null ? 0 : Math.abs(v - center))))
  check(
    Number.isFinite(scale) && scale > Math.max(Math.abs(ref), 1) * Number.EPSILON * 128,
    '模板对比度不足',
  )
  return checkedTemplate({
    width,
    height,
    values: values.map(v => (v === null ? null : Math.round(((v - center) / scale) * maximum))),
  })
}
type Peak = { x: number; y: number; score: number }
const byScore = (a: Peak, b: Peak) => b.score - a.score || a.y - b.y || a.x - b.x
export const atPeak = (box: Bounds, t: Template, p: Peak): Bounds => ({
  left: box.left + p.x,
  top: box.top + p.y,
  right: box.left + p.x + t.width,
  bottom: box.top + p.y + t.height,
})

// For a positive correlation r, fitting the template to the measured block
// means by least squares leaves (1-r²) times the template's centred energy.
// A fit on a subset lower-bounds that residual. Reject only if even this
// bound exceeds the budget for both the threshold and an existing best hit.
function rejectionBound(pattern: Float64Array, n: number, energy: number, minimum: number) {
  if (minimum < 0.65 || n < 24) return
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => pattern[a] - pattern[b])
  const selected: number[] = []
  let total = 0,
    squares = 0
  const budget = energy * (1 - minimum ** 2)
  for (let i = 0; i < Math.floor(n / 4); i++) {
    for (const j of [order[i], order[n - 1 - i]]) {
      selected.push(j)
      total += pattern[j]
      squares += pattern[j] ** 2
    }
    const variance = squares - total ** 2 / selected.length
    if (selected.length >= 6 && variance > budget + 0.08 * energy)
      return { ids: Int32Array.from(selected), mean: total / selected.length, slack: variance - budget }
  }
}

// Every possible integer origin is evaluated. Integral images avoid dependence
// on template area and screen zoom. Validity fractions are measured per cell.
async function scores(
  a: WindowData,
  t: Template,
  tick: Pace,
  minimum: number,
  support?: Uint8Array,
  reverse = false,
) {
  const { width: w, height: h, data } = a
  const nx = w - t.width + 1,
    ny = h - t.height + 1
  check(nx > 0 && ny > 0, '模板大于检索范围')
  const stride = w + 1
  const sum = new Float64Array((h + 1) * stride)
  const valid = a.valid === data.length ? undefined : new Uint32Array(sum.length)
  const nearby = valid && support ? new Uint32Array(sum.length) : undefined
  const ref = data.find(Number.isFinite) ?? 0
  let exact = true,
    range = 0
  for (let y = 0; y < h; y++) {
    if ((y & 127) === 0) await tick(0.25 + (0.08 * y) / h)
    let total = 0,
      n = 0,
      covered = 0
    for (let x = 0, k = y * w, j = (y + 1) * stride + 1; x < w; x++, k++, j++) {
      const v = data[k]
      if (Number.isFinite(v)) {
        if (exact) exact = Number.isInteger(v) && Math.abs(v) <= 65535
        range = Math.max(range, Math.abs(v - ref))
        total += v - ref
        n++
      }
      sum[j] = sum[j - stride] + total
      if (valid) valid[j] = valid[j - stride] + n
      if (nearby) nearby[j] = nearby[j - stride] + (covered += support![k])
    }
    check(Number.isFinite(total) && Number.isFinite(sum[(y + 2) * stride - 1]), '模板检索数值超出范围')
  }
  const m = t.values.length
  const tl = new Int32Array(m),
    tr = new Int32Array(m),
    bl = new Int32Array(m),
    br = new Int32Array(m)
  const size = new Int32Array(m),
    inv = new Float64Array(m),
    pattern = new Float64Array(m)
  let cells = 0,
    ts = 0,
    tss = 0
  for (let y = 0; y < grid(t.height); y++)
    for (let x = 0; x < grid(t.width); x++) {
      const v = t.values[y * grid(t.width) + x]
      if (v === null) continue
      const x0 = edge(t.width, x),
        x1 = edge(t.width, x + 1)
      // The edge rounding of uneven grids must also be reflected.
      const y0 = reverse ? t.height - edge(t.height, y + 1) : edge(t.height, y)
      const y1 = reverse ? t.height - edge(t.height, y) : edge(t.height, y + 1)
      tl[cells] = y0 * stride + x0
      tr[cells] = y0 * stride + x1
      bl[cells] = y1 * stride + x0
      br[cells] = y1 * stride + x1
      size[cells] = (x1 - x0) * (y1 - y0)
      inv[cells] = 1 / size[cells]
      ts += v
      tss += v * v
      pattern[cells++] = v
    }
  const map = new Int32Array(nx * ny).fill(-precision - 1)
  const flat = -precision - 2
  const minCells = Math.ceil(0.9 * cells)
  // Restrict the shortcut to exact integer prefix sums and well-conditioned
  // windows. Flat, masked and low-contrast cases use the full test below.
  const bound =
    exact && !valid ? rejectionBound(pattern, cells, tss - (ts * ts) / cells, minimum) : undefined
  const safe = range * range * cells * 1e-5
  const minBlock = Math.floor(t.width / grid(t.width)) * Math.floor(t.height / grid(t.height))
  const noise = exact ? 0 : cells * ((Number.EPSILON * 16 * range * data.length) / minBlock) ** 2
  for (let y = 0; y < ny; y++)
    for (let x = 0, index = y * nx, origin = y * stride; x < nx; x++, index++, origin++) {
      if ((index & 8191) === 0) await tick(0.33 + (0.47 * index) / map.length)
      if (bound) {
        let sx = 0,
          sxx = 0,
          cross = 0
        const { ids, mean, slack } = bound
        for (let i = 0; i < ids.length; i++) {
          const j = ids[i]
          const v =
            (sum[origin + br[j]] - sum[origin + bl[j]] - (sum[origin + tr[j]] - sum[origin + tl[j]])) *
            inv[j]
          sx += v
          sxx += v * v
          cross += v * pattern[j]
        }
        const vv = sxx - (sx * sx) / ids.length
        const cov = Math.max(0, cross - sx * mean)
        if (vv > safe && cov * cov < vv * slack) {
          map[index] = -precision
          continue
        }
      }
      // A single outlier in another part of a tile must not set the offset
      // for a low-contrast patch. Centre each sum before dividing by area.
      const first = data[y * w + x]
      const offset = Number.isFinite(first) ? first - ref : 0
      let st = 0,
        s = 0,
        ss = 0,
        u = ts,
        uu = tss,
        n = cells
      for (let j = 0; j < cells; j++) {
        const a = origin + tl[j],
          b = origin + tr[j],
          c = origin + bl[j],
          d = origin + br[j]
        const tv = pattern[j]
        let k = inv[j],
          samples = size[j]
        if (valid) {
          const count = valid[d] - valid[c] - (valid[b] - valid[a])
          const spatial = nearby ? nearby[d] - nearby[c] - (nearby[b] - nearby[a]) : count
          if (!covers(count, spatial, size[j])) {
            u -= tv
            uu -= tv * tv
            if (--n < minCells) break
            continue
          }
          k = 1 / count
          samples = count
        }
        const v = (sum[d] - sum[c] - (sum[b] - sum[a]) - offset * samples) * k
        s += v
        ss += v * v
        st += tv * v
      }
      if (n < minCells) continue
      map[index] = flat
      const v = ss - (s * s) / n,
        q = uu - (u * u) / n
      if (!(v > noise + Number.EPSILON * 512 * ss && q > 0)) continue
      const r = (st - (s * u) / n) / Math.sqrt(v) / Math.sqrt(q)
      check(Number.isFinite(r), '相似度无法计算')
      map[index] = Math.round(precision * clamp(r, -1, 1))
    }
  return { nx, ny, map, flat }
}

const maxPeaks = 8192

/** Collect maxima from disjoint origin ranges, including their neighbours.
 * Suppression is deliberately global: two nearby peaks on opposite sides of
 * a tile boundary must compete as if the scan were a single image. */
export class PeakSearch {
  private model: Template
  private local: boolean
  private threshold: number
  private reverse: boolean
  private peaks: Peak[] = []
  private truncated = false
  private supported = 0
  private textured = 0
  private positions = 0
  private best = -Infinity
  constructor(t: Template, threshold: number, local: boolean, reverse = false) {
    this.model = t
    this.threshold = threshold
    this.local = local
    this.reverse = reverse
  }
  async add(a: WindowData, tick: Pace, support?: Uint8Array, core?: Bounds, dx = 0, dy = 0) {
    const floor = this.local ? this.threshold - 0.04 - Number.EPSILON : this.threshold
    const minimum = Math.min(floor, this.best / precision) - 2 / precision
    const { map, nx, ny, flat } = await scores(a, this.model, tick, minimum, support, this.reverse)
    const { left = 0, top = 0, right = nx, bottom = ny } = core ?? {}
    const peaks = this.peaks
    this.positions += (right - left) * (bottom - top)
    for (let y = top; y < bottom; y++) {
      if ((y & 63) === 0) await tick(0.8 + (0.05 * y) / ny)
      for (let x = left, k = y * nx + left; x < right; x++, k++) {
        const s = map[k]
        if (s === -precision - 1) continue
        this.supported++
        if (s === flat) continue
        this.textured++
        this.best = Math.max(this.best, s)
        if (s / precision < floor) continue
        let peak = true
        for (let j = Math.max(0, y - 1); j <= Math.min(ny - 1, y + 1) && peak; j++)
          for (let i = j * nx + Math.max(0, x - 1); i <= j * nx + Math.min(nx - 1, x + 1); i++)
            if (map[i] > s || (i < k && map[i] === s)) {
              peak = false
              break
            }
        if (!peak) continue
        peaks.push({ x: x + dx, y: y + dy, score: s / precision })
        if (peaks.length === maxPeaks * 2) {
          peaks.sort(byScore)
          peaks.length = maxPeaks
          this.truncated = true
        }
      }
    }
  }
  finish() {
    const { model: t, threshold, local, peaks, supported, textured, positions } = this
    let truncated = this.truncated
    peaks.sort(byScore)
    const found: Peak[] = []
    let alternate: number | undefined
    for (const p of peaks) {
      if (found.some(q => 2 * Math.abs(q.x - p.x) < t.width && 2 * Math.abs(q.y - p.y) < t.height))
        continue
      if (local && found.length) {
        alternate = p.score
        break
      }
      if (p.score < threshold) break
      if (found.length === limitMatches) {
        truncated = true
        break
      }
      found.push(p)
    }
    const best = textured ? this.best / precision : undefined
    return { found, best, alternate, truncated, supported, textured, positions }
  }
}

export async function findMatches(
  a: WindowData,
  t: Template,
  threshold: number,
  local: boolean,
  tick: Pace,
  support?: Uint8Array,
  reverse = false,
) {
  const search = new PeakSearch(t, threshold, local, reverse)
  await search.add(a, tick, support)
  return search.finish()
}

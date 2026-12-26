import { type Bounds, check } from './model.ts'
import { footprint, type Part } from './footprint.ts'
import { Neighborhood, type YieldWork } from './neighbors.ts'

export interface ScanGrid {
  area: Bounds
  origin: Uint32Array
  step: number
}
export type Direction = 'both' | 'positive' | 'negative' | 'objects'
export type Link = 'grid' | 'projection' | 'space'
export interface Split {
  direction: Direction
  link: Link
  offset: number
  radius: number
  minimum: number
}
function mapping(grid: ScanGrid) {
  const { area, origin, step } = grid
  const w = Math.ceil((area.right - area.left) / step),
    h = Math.ceil((area.bottom - area.top) / step)
  check(Number.isInteger(step) && step >= 1 && w > 0 && h > 0 && w * h <= 24_000_000, '扫描范围无效')
  const column = (i: number) => Math.floor((origin[2 * i] - area.left) / step)
  const row = (i: number) => Math.floor((origin[2 * i + 1] - area.top) / step)
  return { w, h, column, row }
}
/** Trace across 8 adjacent acquisition cells. Neither the input orientation nor proximity in
 * physical space may bridge a missing scan line. Each sampled cell contains at most one point. */
async function neighbors(grid: ScanGrid, kind: Int8Array, labels: Int32Array, yieldWork: YieldWork) {
  const { w, h, column, row } = mapping(grid),
    pitch = w + 2
  const table = new Uint32Array(pitch * (h + 2))
  const at = (i: number) => (row(i) + 1) * pitch + column(i) + 1
  for (let i = 0; i < kind.length; i++) if (kind[i]) table[at(i)] = i + 1
  const steps = [-pitch - 1, -pitch, -pitch + 1, -1, 1, pitch - 1, pitch, pitch + 1]
  const stack = new Int32Array(kind.length)
  let label = 0,
    total = 0
  for (let i = 0; i < kind.length; i++) {
    if (!kind[i] || labels[i]) continue
    labels[i] = ++label
    let n = 1
    stack[0] = i
    for (let j = 0; j < n; j++) {
      const a = at(stack[j])
      for (let k = 0; k < steps.length; k++) {
        const b = table[a + steps[k]] - 1
        if (b >= 0 && !labels[b] && kind[b] === kind[i]) {
          labels[b] = label
          stack[n++] = b
        }
      }
      if ((++total & 16383) === 0) await yieldWork(total / kind.length)
    }
  }
  return label
}
const maxParts = 2000
/** Labels are -1 for denoising rejects, 0 for background or excluded components and
 * a stable one-based rank by point count for reported components. */
export async function partition(
  p: Float64Array,
  labels: Int32Array,
  settings: Split,
  grid: ScanGrid | undefined,
  yieldWork: YieldWork,
) {
  const { direction, offset, radius, minimum, link } = settings
  const kind = new Int8Array(labels.length)
  let candidate = 0
  for (let i = 0; i < kind.length; i++) {
    if (labels[i] < 0) continue
    const z = p[3 * i + 2]
    if (direction === 'objects') kind[i] = 1
    else if (z > offset && direction !== 'negative') kind[i] = 1
    else if (z < -offset && direction !== 'positive') kind[i] = -1
    if (kind[i]) candidate++
  }
  if (!candidate) return { parts: [] as Part[], suppressed: 0, omitted: 0, candidate }
  let count = 0
  if (link === 'grid' && grid) count = await neighbors(grid, kind, labels, t => yieldWork(0.68 * t))
  else {
    const index = await Neighborhood.build(
      p,
      link === 'projection' ? 2 : 3,
      t => yieldWork(0.26 * t),
      kind,
    )
    count = await index.components(kind, radius, labels, t => yieldWork(0.26 + 0.42 * t))
  }
  const sizes = new Uint32Array(count + 1)
  for (let i = 0; i < labels.length; i++) if (labels[i] > 0) sizes[labels[i]]++
  const ranked: number[] = []
  for (let i = 1; i < sizes.length; i++) if (sizes[i] >= minimum) ranked.push(i)
  ranked.sort((a, b) => sizes[b] - sizes[a] || a - b)
  const suppressed = count - ranked.length,
    omitted = Math.max(0, ranked.length - maxParts)
  if (omitted) ranked.length = maxParts
  const ranks = new Uint32Array(count + 1),
    start = new Uint32Array(ranked.length + 2)
  for (let k = 0; k < ranked.length; k++) {
    ranks[ranked[k]] = k + 1
    start[k + 2] = start[k + 1] + sizes[ranked[k]]
  }
  const ids = new Uint32Array(start.at(-1)!),
    cursor = start.slice()
  for (let i = 0; i < labels.length; i++)
    if (labels[i] > 0) {
      const id = (labels[i] = ranks[labels[i]])
      if (id) ids[cursor[id]++] = i
    }
  await yieldWork(0.7)
  const coords = grid && mapping(grid),
    parts: Part[] = []
  for (let k = 1; k <= ranked.length; k++) {
    const group = ids.subarray(start[k], start[k + 1])
    let low = Infinity,
      high = -Infinity,
      peak = group[0],
      sum = 0
    let left = Infinity,
      right = -Infinity,
      first = Infinity,
      last = -Infinity,
      edge = false
    for (let j = 0; j < group.length; j++) {
      const i = group[j],
        v = p[3 * i + 2]
      if (direction === 'objects' ? v > high : Math.abs(v) > Math.abs(p[3 * peak + 2])) peak = i
      low = Math.min(low, v)
      high = Math.max(high, v)
      sum += v
      if (grid && coords) {
        const x = grid.origin[i * 2],
          y = grid.origin[i * 2 + 1]
        left = Math.min(left, x)
        right = Math.max(right, x)
        first = Math.min(first, y)
        last = Math.max(last, y)
        if (!edge) {
          const u = coords.column(i),
            v = coords.row(i)
          edge = !u || !v || u === coords.w - 1 || v === coords.h - 1
        }
      }
    }
    // Report a second reading without changing membership, the dimensions of
    // the bounding box, or the extreme point used for tracing.
    const skip = Math.floor(group.length / 20)
    let trimmedHeight: number | undefined
    if (skip) {
      const z = Float64Array.from(group, i => p[3 * i + 2]).sort()
      const innerLow = z[skip],
        innerHigh = z[z.length - 1 - skip]
      trimmedHeight = direction === 'objects' ? innerHigh - innerLow : high < 0 ? innerLow : innerHigh
    }
    parts.push({
      ...footprint(p, group),
      id: k,
      count: group.length,
      peak,
      height: direction === 'objects' ? high - low : p[3 * peak + 2],
      trimmedHeight,
      low,
      high,
      mean: sum / group.length,
      source: grid ? { left, right, first, last, edge } : undefined,
    })
    if ((k & 31) === 0 || group.length > 8192) await yieldWork(0.7 + (0.3 * start[k + 1]) / ids.length)
  }
  return { parts, suppressed, omitted, candidate }
}

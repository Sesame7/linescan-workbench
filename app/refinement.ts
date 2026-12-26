import { check, type Cloud, type Options, type Bounds } from './model.ts'
import type { Parameters, Processed } from './processing.ts'
import type { Part } from './footprint.ts'

export interface RefineJob {
  area?: Bounds
  settings: Options
  axes: Processed['axes']
  params: Parameters
  datum: Processed['datum']
  target: number
  count: number
  /** Source IDs, or row-major offsets inside area for an organized scan. */
  sites: Uint32Array
  labels: Uint32Array
}
export interface Refinement extends Pick<
  Processed,
  'candidate' | 'suppressed' | 'omitted' | 'settings' | 'removed' | 'spacing'
> {
  part: Part
  matched: number
  foreign: number
  fragments: number
  input: number
  missingLines: number
  peak: { x: number; y: number; z: number; index?: number; col?: number; line?: number }
  area?: Bounds
  /** One bit per original sample, allocated only for the component being traced. */
  mask?: Uint32Array
}
export const maxCells = 24_000_000
export function refineJob(
  c: Cloud,
  scope: Bounds,
  r: Processed,
  q: Parameters,
  settings: Options,
  p: Part,
): RefineJob {
  const a = p.source,
    pad = Math.max(4, c.step * 3)
  const area = a
    ? {
        left: Math.max(scope.left, a.left - pad),
        right: Math.min(scope.right, a.right + 1 + pad),
        top: Math.max(scope.top, a.first - pad),
        bottom: Math.min(scope.bottom, a.last + 1 + pad),
      }
    : undefined
  if (area)
    check(
      (area.right - area.left) * (area.bottom - area.top) <= maxCells,
      '复测范围超过 2400 万像素，请框选较小区域后处理',
    )
  const sites = new Uint32Array(r.labels.length),
    labels = new Uint32Array(r.labels.length)
  let count = 0,
    used = 0
  for (let i = 0; i < r.labels.length; i++) {
    const id = r.labels[i]
    if (id < 1) continue
    if (area) {
      const x = c.origin![2 * i],
        y = c.origin![2 * i + 1]
      if (x < area.left || x >= area.right || y < area.top || y >= area.bottom) continue
      sites[used] = (y - area.top) * (area.right - area.left) + x - area.left
    } else sites[used] = c.sourceIds?.[i] ?? i
    labels[used++] = id
    if (id === p.id) count++
  }
  check(count === p.count && count > 0, '无法追溯选中区域的采样点')
  return {
    area,
    settings,
    axes: r.axes,
    datum: r.datum,
    // Re-estimate automatic radii in the full-density set. Explicit user radii,
    // absolute height thresholds and the original datum remain fixed.
    params: { ...q, anchors: [], offset: r.settings.offset, tolerance: r.settings.tolerance },
    target: p.id,
    count,
    sites: sites.slice(0, used),
    labels: labels.slice(0, used),
  }
}

export function originalMembers(r: Refinement) {
  const { left, right, top } = r.area!,
    w = right - left
  const mask = r.mask!,
    out = new Uint32Array(r.part.count * 2)
  let next = 0
  for (let i = 0; i < mask.length; i++) {
    let word = mask[i]
    while (word) {
      const index = i * 32 + 31 - Math.clz32(word & -word)
      out[next++] = left + (index % w)
      out[next++] = top + Math.floor(index / w)
      word &= word - 1
    }
  }
  return out
}

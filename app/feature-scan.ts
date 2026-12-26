import type { Engine } from './data.ts'
import { check, type Bounds, type Options } from './model.ts'
import { PeakSearch, columnSupport } from './matcher.ts'
import { areaSize, readWindow, type WindowData, type Pace } from './window.ts'
import type { FeatureSpec } from './feature.ts'

export const suggestedArea = 8_000_000
export const scanLimit = 1_000_000_000
const span = (n: number, cap: number) => Math.ceil(n / Math.ceil(n / cap))

/** Split the lattice of possible template origins, not the image itself.
 * A one-position border supports the peak test. One more neighbouring
 * column is needed for the sparse-height coverage test. */
export function* searchTiles(box: Bounds, model: { width: number; height: number }, budget = 4_500_000) {
  const { width: w, height: h } = model
  const nx = box.right - box.left - w + 1,
    ny = box.bottom - box.top - h + 1
  if (areaSize(box) <= budget) {
    yield {
      bounds: box,
      dx: 0,
      dy: 0,
      core: { left: 0, top: 0, right: nx, bottom: ny },
      pixels: { left: 0, top: 0, right: box.right - box.left, bottom: box.bottom - box.top },
    }
    return
  }
  const width = Math.min(2800, box.right - box.left)
  const height = Math.floor(budget / width)
  check(nx > 0 && ny > 0 && height >= h + 2 && width >= w, '检索区或模板尺寸无效')
  const sx = box.right - box.left === width ? nx : span(nx, width - w - 3)
  const sy = box.bottom - box.top <= height ? ny : span(ny, height - h - 1)
  for (let y = 0; y < ny; y += sy)
    for (let x = 0; x < nx; x += sx) {
      const dx = Math.max(0, x - 2),
        dy = Math.max(0, y - 1)
      const x1 = Math.min(nx, x + sx),
        y1 = Math.min(ny, y + sy)
      const bounds = {
        left: box.left + dx,
        top: box.top + dy,
        right: Math.min(box.right, box.left + x1 + w + 1),
        bottom: Math.min(box.bottom, box.top + y1 + h),
      }
      const core = { left: x - dx, top: y - dy, right: x1 - dx, bottom: y1 - dy }
      // Count each original pixel once, including the trailing footprint.
      const pixels = {
        ...core,
        right: x1 === nx ? bounds.right - bounds.left : core.right,
        bottom: y1 === ny ? bounds.bottom - bounds.top : core.bottom,
      }
      yield { bounds, core, pixels, dx, dy }
    }
}
function counts(a: WindowData, region: Bounds, support?: Uint8Array) {
  const n = areaSize(region)
  if (a.valid === a.data.length) return [n, n]
  let valid = 0,
    covered = 0
  for (let y = region.top; y < region.bottom; y++) {
    const end = y * a.width + region.right
    for (let j = y * a.width + region.left; j < end; j++) {
      if (Number.isFinite(a.data[j])) valid++
      if (support) covered += support[j]
    }
  }
  return [valid, support ? covered : valid]
}

export async function scanFeatures(
  e: Engine,
  s: FeatureSpec,
  settings: Options,
  box: Bounds,
  tick: Pace,
) {
  const search = new PeakSearch(s.model, s.similarity / 100, s.local, s.reverse)
  const total = areaSize(box)
  let valid = 0,
    covered = 0,
    done = 0,
    nominal = 1,
    nominalSpatial = 1
  for (const { bounds, core, pixels, dx, dy } of searchTiles(box, s.model)) {
    const count = areaSize(pixels)
    const progress: Pace = (n, force) => tick((0.88 * (done + count * n)) / total, force)
    const a = await readWindow(e, bounds, s.channel, settings, {
      limit: 4_500_000,
      tick: progress,
      from: 0,
      to: 0.25,
    })
    const support = s.channel === 'height' && s.spread ? columnSupport(a) : undefined
    const [v, c] = counts(a, pixels, support)
    valid += v
    covered += c
    if (s.local) {
      // The largest possible local search (2048 x 2048) fits in one tile.
      const b = {
        left: s.box.left - box.left,
        top: s.box.top - box.top,
        right: s.box.right - box.left,
        bottom: s.box.bottom - box.top,
      }
      const [m, k] = counts(a, b, support)
      nominal = m / areaSize(b)
      nominalSpatial = k / areaSize(b)
    }
    await search.add(a, progress, support, core, dx, dy)
    await progress(1)
    done += count
  }
  check(total === done, '部件检索未覆盖选区')
  return {
    ...search.finish(),
    valid,
    total,
    nominal,
    nominalSpatial,
    coverage: valid / total,
    spatial: covered / total,
  }
}

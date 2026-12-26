import type { Spot, SurfaceSpec } from './surface.ts'
import type { Pace } from './window.ts'

const byPeak = (a: Spot, b: Spot) =>
  Math.abs(b.peak) - Math.abs(a.peak) || b.count - a.count || a.line - b.line || a.col - b.col
const storedSpots = 1000
/** Same-sign eight-connected components. Invalid samples are barriers.
 * 1/2 are pending signs, 3/4 visited, 0 unselected. Retain the entire mask,
 * including when the ranked inspection list reaches its fixed storage cap. */
export async function components(
  delta: Float64Array | Uint8Array,
  spec: Pick<SurfaceSpec, 'box' | 'sign' | 'minimum'> & Partial<Pick<SurfaceSpec, 'baseline' | 'ridge'>>,
  threshold: number,
  epsilon: number,
  tick: Pace,
) {
  const {
    box: { left, right, top, bottom },
    minimum,
    sign,
  } = spec
  const w = right - left,
    h = bottom - top,
    n = delta.length
  const mask = new Uint8Array(n)
  const spots: Spot[] = []
  let count = 0,
    flagged = 0,
    small = 0,
    selected = 0
  for (let k = 0; k < n; k++) {
    const v = delta[k]
    if (sign !== 'negative' && v > threshold + epsilon) mask[k] = 1
    if (sign !== 'positive' && v < -threshold - epsilon) mask[k] = 2
    if (mask[k]) selected++
  }
  const queue = new Uint32Array(selected)
  for (let k = 0; k < n && selected; k++) {
    if ((k & 65535) === 0) await tick(0.75 + (0.24 * k) / n)
    const tag = mask[k]
    if (tag !== 1 && tag !== 2) continue
    const positive = tag === 1
    let from = 0,
      stop = 1,
      x0 = w,
      x1 = -1,
      y0 = h,
      y1 = -1,
      peak = delta[k],
      at = k,
      mean = 0
    queue[0] = k
    mask[k] += 2
    while (from < stop) {
      const index = queue[from++],
        row = Math.floor(index / w),
        col = index - row * w
      if ((from & 65535) === 0) await tick(0.75 + (0.24 * k) / n)
      const value = delta[index]
      if (positive ? value > peak : value < peak) {
        peak = value
        at = index
      }
      mean += (value - mean) / from
      x0 = Math.min(x0, col)
      x1 = Math.max(x1, col)
      y0 = Math.min(y0, row)
      y1 = Math.max(y1, row)
      for (let j = Math.max(0, row - 1); j <= Math.min(row + 1, h - 1); j++) {
        const end = j * w + Math.min(w - 1, col + 1)
        for (let i = j * w + Math.max(0, col - 1); i <= end; i++) {
          if (mask[i] !== tag) continue
          mask[i] += 2
          queue[stop++] = i
        }
      }
    }
    const span = spec.baseline === 'ridgeY' ? y1 - y0 + 1 : x1 - x0 + 1
    if (stop < minimum || (spec.ridge && span < spec.ridge.span)) {
      small += stop
      for (let i = 0; i < stop; i++) mask[queue[i]] = 0
      continue
    }
    count++
    flagged += stop
    const spot = {
      box: { left: left + x0, right: left + x1 + 1, top: top + y0, bottom: top + y1 + 1 },
      count: stop,
      peak,
      col: left + (at % w),
      line: top + Math.floor(at / w),
      mean,
    }
    spots.push(spot)
    if (spots.length >= storedSpots * 2) {
      spots.sort(byPeak)
      spots.length = storedSpots
    }
  }
  spots.sort(byPeak)
  if (spots.length > storedSpots) spots.length = storedSpots
  return { spots, mask, count, flagged, small }
}

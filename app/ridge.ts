import { check, type Bounds } from './model.ts'
import { median, type Pace, type WindowData } from './window.ts'

/** Distance to either background strip and minimum extent along the feature. */
export type Ridge = { radius: number; span: number }
export const isRidge = (baseline: string) => baseline === 'ridgeX' || baseline === 'ridgeY'
const stepOf = (radius: number) => 2 * Math.round(radius / 3)
export function checkedRidge(rule: Ridge | undefined, box: Bounds, vertical: boolean): Ridge {
  const { radius, span } = rule ?? { radius: 0, span: 0 }
  check(Number.isSafeInteger(radius) && radius >= 2 && radius <= 256, '背景距离应为 2 到 256 个像素')
  const w = box.right - box.left,
    h = box.bottom - box.top
  const along = vertical ? h : w,
    across = vertical ? w : h
  check(across > 2 * radius && along > 4 * stepOf(radius), '选区过窄，请缩小背景距离或扩大选区')
  check(Number.isSafeInteger(span) && span >= 1 && span <= along, '最短跨度应为不大于选区长度的正整数')
  return { radius, span }
}

export function initialRidge(box: Bounds, vertical: boolean): Ridge {
  const w = box.right - box.left,
    h = box.bottom - box.top
  const along = vertical ? h : w,
    across = vertical ? w : h
  const radius = Math.max(2, Math.min(24, Math.floor(across / 44), Math.floor(along / 8)))
  return { radius, span: Math.min(along, radius * 4) }
}
export const ridgeDetails = ({ radius, span }: Ridge) =>
  [
    ['背景距离', radius + ' px'],
    ['最短跨度', span + ' px'],
  ] as [string, string][]

// A long narrow mark must be darker or brighter than BOTH local backgrounds.
// Work in along/across coordinates for both sensor orientations. Sums are relative
// to an observed origin so large offsets in height coordinates cancel accurately.
async function localContrast(
  a: WindowData,
  vertical: boolean,
  radius: number,
  noise: Float64Array | undefined,
  tick: Pace,
) {
  const { data, width, height } = a
  const w = vertical ? height : width,
    h = vertical ? width : height
  const dx = vertical ? width : 1,
    dy = vertical ? 1 : width
  const narrow = Math.floor(radius / 12),
    wide = Math.floor(radius / 2),
    half = stepOf(radius) / 2
  const result = new Float64Array(w * h).fill(NaN)
  const origin = data.find(Number.isFinite) ?? 0
  const sum = new Float64Array(h + 1),
    count = new Uint32Array(h + 1)
  const sliding = new Float64Array(h),
    valid = new Int32Array(h)
  let samples = 0,
    mag = 0
  // Keep one sliding strip with a prefix along its short measurement axis.
  // Memory stays proportional to the number of scan lines, not the window area.
  const update = (x: number, sign: number) => {
    for (let y = 0, i = x * dx; y < h; y++, i += dy) {
      const value = data[i]
      if (!Number.isFinite(value)) continue
      mag = Math.max(mag, Math.abs(value))
      sliding[y] += sign * (value - origin)
      valid[y] += sign
      if (!valid[y]) sliding[y] = 0
    }
  }
  for (let x = 0; x < half; x++) update(x, 1)
  let extent = 0
  const band = (y: number, r: number) => {
    const left = Math.max(0, y - r),
      right = Math.min(h, y + r + 1)
    const n = count[right] - count[left]
    return 2 * n >= (right - left) * extent ? (sum[right] - sum[left]) / n : NaN
  }
  for (let x = 0; x < w; x++) {
    if ((x & 31) === 0) await tick(0.24 + (0.12 * x) / w)
    if (x + half < w) update(x + half, 1)
    if (x > half) update(x - half - 1, -1)
    extent = Math.min(w, x + half + 1) - Math.max(0, x - half)
    for (let y = 0; y < h; y++) {
      sum[y + 1] = sum[y] + sliding[y]
      count[y + 1] = count[y] + valid[y]
    }
    check(Number.isFinite(sum[h]), '局部对比超出数值范围')
    for (let y = radius; y < h - radius; y++) {
      if (!Number.isFinite(data[x * dx + y * dy])) continue
      const mid = band(y, narrow),
        one = band(y - radius, wide),
        two = band(y + radius, wide)
      if (!Number.isFinite(mid) || !Number.isFinite(one) || !Number.isFinite(two)) continue
      const delta = mid - Math.max(Math.min(one, two), Math.min(mid, Math.max(one, two)))
      result[y * w + x] = delta
      if (noise) noise[samples++] = Math.abs(mid - (one / 2 + two / 2))
    }
  }
  return {
    result,
    w,
    h,
    dx,
    dy,
    mag,
    threshold: noise ? (1.5 * median(noise, samples)) / 0.67448975 : NaN,
  }
}

// Vote along short straight segments at several slopes. Never boost a pixel
// beyond its own contrast. Missing stations do not bridge a gap in a vote.
export async function ridgeResponse(
  a: WindowData,
  vertical: boolean,
  rule: Ridge,
  noise: Float64Array | undefined,
  tick: Pace,
) {
  const { result, w, h, dx, dy, mag, threshold } = await localContrast(
    a,
    vertical,
    rule.radius,
    noise,
    tick,
  )
  const step = stepOf(rule.radius)
  const slopes = [...new Set(Array.from({ length: 9 }, (_, k) => Math.round(((k - 4) * step) / 6)))]
  const stride = slopes.map(s => s * w + step)
  const margin = 4 * step
  const edge = rule.radius + 4 * Math.max(...slopes)
  a.data.fill(NaN)
  for (let y = rule.radius; y < h - rule.radius; y++) {
    if ((y & 7) === 0) await tick(0.36 + (0.25 * y) / h)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const v = result[i]
      if (!Number.isFinite(v)) continue
      const index = x * dx + y * dy
      if (v === 0) {
        a.data[index] = 0
        continue
      }
      const sign = v > 0 ? 1 : -1,
        limit = Math.abs(v)
      let best = 0,
        available = false
      const interior = x >= margin && x < w - margin && y >= edge && y < h - edge
      for (let d = 0; d < stride.length; d++) {
        const offset = stride[d]
        let sum = 2 * v,
          count = 0
        if (interior) {
          for (let j = 1; j <= 4; j++) {
            const u = result[i + j * offset]
            if (!Number.isFinite(u)) break
            sum += u
            count++
          }
          for (let j = 1; j <= 4; j++) {
            const u = result[i - j * offset]
            if (!Number.isFinite(u)) break
            sum += u
            count++
          }
        } else {
          for (let direction = -1; direction <= 1; direction += 2) {
            for (let j = 1; j <= 4; j++) {
              const xx = x + direction * j * step,
                yy = y + direction * j * slopes[d]
              if (xx < 0 || xx >= w || yy < 0 || yy >= h) break
              const u = result[i + direction * j * offset]
              if (!Number.isFinite(u)) break
              sum += u
              count++
            }
          }
        }
        if (count < 4) continue
        available = true
        best = Math.max(best, (sign * sum) / (count + 2))
        if (best >= limit) break
      }
      if (available) a.data[index] = sign * Math.min(limit, best)
    }
  }
  return { mag, threshold }
}

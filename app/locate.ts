import { check, clamp, type Section } from './model.ts'
import { measuredAxis, guidesFor } from './profile-tools.ts'

export interface EdgePair {
  polarity: 'light' | 'dark'
  level: number | null
  contrast: number
}
export function edgeOptions(q: EdgePair): EdgePair {
  check(
    q &&
      (q.polarity === 'light' || q.polarity === 'dark') &&
      (q.level === null || Number.isFinite(q.level)) &&
      Number.isFinite(q.contrast) &&
      q.contrast >= 0,
    '双边缘参数无效',
  )
  return { polarity: q.polarity, level: q.level, contrast: q.contrast }
}

/** Both boundaries must be observed. A bright/dark interval touching a border,
 * a second target or a missing sample must not produce a plausible width. */
export function edgePair(s: Section, a: number, b: number, q: EdgePair, base = 0) {
  const low = Math.min(a, b),
    high = Math.max(a, b)
  const { values: v, valid, x } = s
  let min = Infinity,
    max = -Infinity
  for (let i = low; i <= high; i++) {
    check(valid[i] && Number.isFinite(v[i]), '边缘区间有缺测点')
    min = Math.min(min, v[i])
    max = Math.max(max, v[i])
  }
  check(max > min && max - min >= q.contrast, '对比度不足')
  const level = q.level ?? min / 2 + max / 2
  check(level > min && level < max, '未跨过阈值')
  const polarity = q.polarity === 'light' ? 1 : -1
  const delta = (i: number) => polarity * (v[i] - level)
  check(delta(low) < 0 && delta(high) < 0, '目标触边或极性不符')
  if (x) check(measuredAxis('groove', s, [low, high]), 'X 坐标不单调')
  const at = (i: number) => (x ? x[i] : i + base)
  let first = -1,
    last = -1,
    weight = 0,
    centroid = 0
  for (let i = low + 1; i < high; i++) {
    const intensity = delta(i)
    if (intensity <= 0) continue
    if (first < 0) first = i
    else check(last === i - 1, '区间内有多个目标')
    last = i
    weight += intensity
    centroid += (at(i) - centroid) * (intensity / weight)
  }
  check(first >= 0 && last >= first, '未找到成对边缘')
  const f0 = (level - v[first - 1]) / (v[first] - v[first - 1])
  const f1 = (level - v[last]) / (v[last + 1] - v[last])
  const u = at(first - 1) + (at(first) - at(first - 1)) * f0
  const w = at(last) + (at(last + 1) - at(last)) * f1
  return {
    width: Math.abs(w - u),
    center: u / 2 + w / 2,
    centroid,
    first: u,
    last: w,
    contrast: max - min,
    level,
    left: first - 1 + f0,
    right: last + f1,
  }
}
export function edgeGuides(s: Section, pins: number[], q: EdgePair) {
  const { level, left, right } = edgePair(s, pins[0], pins[1], q)
  const guides = guidesFor(pins)
  guides.dots = [
    { x: left, y: level },
    { x: right, y: level },
  ]
  guides.paths = [guides.dots]
  return guides
}

export interface Tracking {
  radius: number
  minimum: number
  pattern: number[]
}
export const maxRadius = 512
const samples = (width: number) => Math.min(96, width)
const site = (i: number, n: number, width: number) => Math.round((i * (width - 1)) / (n - 1))
/** Save a normalized 1-D shape with no intensity level, offsets or file identity.
 * The same fixed shape is compared on all lines so errors cannot accumulate. */
export function teach(s: Section, pins: number[]) {
  const left = Math.min(...pins),
    width = Math.max(...pins) - left + 1,
    n = samples(width)
  check(n >= 5, '跟踪需要至少 5 列')
  const pattern: number[] = []
  let mean = 0
  for (let i = 0; i < n; i++) {
    const j = left + site(i, n, width)
    check(s.valid[j] && Number.isFinite(s.values[j]), '当前剖面缺点，请换一行')
    const v = s.values[j]
    pattern.push(v)
    mean += (v - mean) / (i + 1)
  }
  const scale = Math.hypot(...pattern.map(v => v - mean))
  check(Number.isFinite(scale) && scale > 0, '当前区间缺少可跟踪的变化')
  return pattern.map(v => Number(((v - mean) / scale).toFixed(8)))
}
export function trackingOptions(q: Tracking, width: number): Tracking {
  check(
    q && Number.isInteger(q.radius) && q.radius >= 1 && q.radius <= maxRadius,
    '搜索半径应为 1 到 512 列',
  )
  check(Number.isFinite(q.minimum) && q.minimum >= 0.1 && q.minimum <= 1, '匹配度应在 10% 至 100% 之间')
  const p = q.pattern
  check(
    width >= 5 &&
      Array.isArray(p) &&
      p.length === samples(width) &&
      p.every(Number.isFinite) &&
      Math.abs(p.reduce((sum, v) => sum + v, 0)) < 1e-5 &&
      Math.abs(Math.hypot(...p) - 1) < 1e-5,
    '请重新记录跟踪轮廓',
  )
  return { radius: q.radius, minimum: q.minimum, pattern: p.slice() }
}
export function tracker(q: Tracking, width: number) {
  const { pattern: p, radius: r, minimum } = q
  const n = p.length
  const indices = Uint32Array.from(p, (_, i) => site(i, n, width))
  const center = p.reduce((sum, v) => sum + v, 0) / n
  const unit = Math.hypot(...p.map(v => v - center))
  const ref = Float64Array.from(p, v => (v - center) / unit)
  const scores = new Float64Array(2 * r + 1)
  return (s: Section, left: number) => {
    const { valid, values } = s
    const from = Math.max(-r, -left),
      to = Math.min(r, values.length - left - width)
    let best = -Infinity,
      offset = 0
    for (let d = from; d <= to; d++) {
      const start = left + d,
        origin = values[start]
      let sum = 0,
        sum2 = 0,
        dot = 0,
        count = 0
      for (; count < n; count++) {
        const k = start + indices[count]
        if (!valid[k]) break
        const a = values[k] - origin
        sum += a
        sum2 += a * a
        dot += a * ref[count]
      }
      const variance = sum2 - (sum * sum) / n
      const score = count === n && variance > 0 ? clamp(dot / Math.sqrt(variance), -1, 1) : -Infinity
      scores[d + r] = score
      if (score > best) {
        best = score
        offset = d
      }
    }
    const fail = (issue: string) => ({ issue, offset: NaN, score: Number.isFinite(best) ? best : NaN })
    if (!Number.isFinite(best)) return fail('缺少可匹配的轮廓')
    if (best + 1e-12 < minimum) return fail('匹配度不足')
    // Distinct local maxima (including a plateau) with near-identical
    // scores are ambiguous. An isolated maximum on a broad slope is fine.
    for (let d = from; d <= to; d++) {
      const value = scores[d + r]
      if (d === offset || value < best - 0.01) continue
      if (best - value <= 1e-10) return fail('有多个匹配位置')
      if (Math.abs(d - offset) < 2) continue
      if ((d === from || value >= scores[d + r - 1]) && (d === to || value >= scores[d + r + 1]))
        return fail('有多个匹配位置')
    }
    if (Math.abs(offset) === r && best < 1 - 1e-10) return fail('匹配触及搜索边界')
    return { offset, score: best, issue: '' }
  }
}

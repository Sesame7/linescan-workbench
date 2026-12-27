import { check, type Section } from './model.ts'
import { fitLine, fitCircle } from './geometry.ts'
import { minimumBand } from './straightness.ts'
import { metric, residuals, type Result } from './dimensions.ts'
import type { Scale } from './scale.ts'
import { pathScale } from './transect.ts'
import type { XY } from './view.ts'

export type ProfileTool = 'difference' | 'step' | 'groove' | 'extrema' | 'profileLine' | 'arc'
/** X values in drawing instructions are fractional sample indices. The chart handles projection. */
export interface Guides {
  reference?: boolean
  pins: number[]
  bands: [number, number][]
  paths: XY[][]
  dots: XY[]
}
export interface SectionResult extends Result {
  guides: Guides
}
export function guidesFor(pins: number[]): Guides {
  const bands: [number, number][] = []
  for (let i = 1; i < pins.length; i += 2)
    bands.push([Math.min(pins[i - 1], pins[i]), Math.max(pins[i - 1], pins[i])])
  return { pins, bands, paths: [], dots: [] }
}
function monotone(s: Section, l: number, h: number) {
  if (!s.x) return false
  let first = NaN,
    sign = 0
  for (let i = l; i <= h; i++) {
    if (!s.valid[i]) continue
    const x = s.x[i]
    if (!Number.isFinite(x)) return false
    if (Number.isFinite(first)) {
      const d = Math.sign(x - first)
      if (!d || (sign && d !== sign)) return false
      sign = d
    }
    first = x
  }
  return !!sign
}
export function measuredAxis(tool: ProfileTool, s: Section, pins: number[]) {
  if (!s.x) return false
  if (tool === 'arc' || tool === 'profileLine') return true
  if (pins.length < 2) return true
  const [a, b] = pins
  return tool === 'difference'
    ? Number.isFinite(s.x[a]) && Number.isFinite(s.x[b])
    : monotone(s, Math.min(a, b), Math.max(a, b))
}
export function sectionMeasure(
  tool: ProfileTool,
  s: Section,
  pins: number[],
  cal: Scale = {},
  name = 'Z',
  numeric = true,
  step = 1,
  draw = true,
): SectionResult {
  const { values: v, valid } = s
  check(pins.length === (tool === 'step' ? 4 : 2), '请选取完整区间')
  check(
    pins.every(k => Number.isSafeInteger(k) && valid[k] && Number.isFinite(v[k])),
    '所选位置没有有效值',
  )
  const guides = guidesFor(pins)
  const [a, b] = pins
  const [lo, hi] = guides.bands[0]
  check(hi > lo, '请选两个不同位置')
  const measured = measuredAxis(tool, s, pins)
  const xs = s.path ? pathScale(s.path, cal) : measured ? cal.x : cal.column
  const zs = numeric ? cal.z : undefined
  const xu = xs ? 'mm' : measured && !s.path ? '原始单位' : 'px',
    zu = zs
      ? 'mm'
      : numeric
        ? '原始单位'
        : name === '灰度'
          ? ''
          : name === '有效率 (%)'
            ? '百分点'
            : name
  const x = (k: number) => (measured ? s.x![k] : k)
  const xv = (k: number) => x(k) * (xs ?? 1)
  const zv = (k: number) => v[k] * (zs ?? 1)
  const point = (i: number) => ({ x: i, y: v[i] })
  if (tool === 'difference') {
    const dx = xv(b) - xv(a),
      dz = zv(b) - zv(a)
    guides.paths.push([point(a), point(b)])
    return {
      guides,
      readings: [
        metric(s.path ? '投影差' : measured ? 'ΔX' : '横向差', dx, xu),
        metric('Δ' + name, dz, zu),
        ...(numeric && xu === zu ? [metric('距离', Math.hypot(dx, dz), xu)] : []),
      ],
    }
  }
  if (tool === 'step') {
    const [l, h] = guides.bands[1]
    check(h > l && (l > hi || h < lo), '需要两段不重叠的平台')
    function plateau(from: number, to: number) {
      let count = 0,
        value = 0
      for (let i = from; i <= to; i++)
        if (valid[i] && Number.isFinite(v[i])) value += (v[i] - value) / ++count
      check(count >= 2, '每段平台至少需要两个有效点')
      guides.paths.push([
        { x: from, y: value },
        { x: to, y: value },
      ])
      return { count, value: value * (zs ?? 1) }
    }
    const first = plateau(lo, hi),
      second = plateau(l, h)
    return {
      guides,
      readings: [
        metric(numeric ? '台阶 Δ' + name : '均值差', second.value - first.value, zu),
        metric('平台 A', first.value, zu),
        metric('平台 B', second.value, zu),
        metric('A 有效点', first.count, '点', true),
        metric('B 有效点', second.count, '点', true),
      ],
    }
  }
  if (tool === 'extrema') {
    let peak = lo,
      valley = lo,
      n = 0
    for (let i = lo; i <= hi; i++)
      if (valid[i] && Number.isFinite(v[i])) {
        if (v[i] > v[peak]) peak = i
        if (v[i] < v[valley]) valley = i
        n++
      }
    guides.dots.push(point(peak), point(valley))
    return {
      guides,
      readings: [
        metric('峰谷差', zv(peak) - zv(valley), zu),
        metric('间距', Math.abs(xv(peak) - xv(valley)), xu),
        metric('峰值', zv(peak), zu, true),
        metric('谷值', zv(valley), zu, true),
        metric('峰位置', peak, s.path ? '采样序号' : '列', true),
        metric('谷位置', valley, s.path ? '采样序号' : '列', true),
        metric('有效点', n, '点', true),
      ],
    }
  }
  if (tool === 'groove') {
    check(hi - lo >= 2, '两侧边缘之间至少留一个采样点')
    const slope = (v[hi] - v[lo]) / (x(hi) - x(lo))
    const base = (i: number) => v[lo] + slope * (x(i) - x(lo))
    const deviation = (i: number) => v[i] - base(i)
    let center = lo
    for (let i = lo; i <= hi; i++) {
      check(valid[i] && Number.isFinite(v[i]), '区间有缺测点，无法确定半高宽')
      if (Math.abs(deviation(i)) > Math.abs(deviation(center))) center = i
    }
    const depth = deviation(center),
      half = depth / 2
    check(
      Number.isFinite(depth) &&
        Math.abs(depth) > Number.EPSILON * Math.max(1, Math.abs(v[lo]), Math.abs(v[hi])) * 10,
      '区间没有可测峰谷',
    )
    function crossing(dir: number) {
      let i = center
      while (i >= lo && i <= hi && deviation(i) / half > 1) i += dir
      check(i >= lo && i <= hi, '缺少半高交点')
      const j = i - dir
      const f = (half - deviation(j)) / (deviation(i) - deviation(j))
      const p = { x: j + dir * f, y: v[j] + f * (v[i] - v[j]) }
      guides.dots.push(p)
      return xv(j) + (xv(i) - xv(j)) * f
    }
    const from = crossing(-1),
      to = crossing(1)
    guides.paths.push(
      [point(lo), point(hi)],
      [...guides.dots],
      [{ x: center, y: base(center) }, point(center)],
    )
    return {
      guides,
      readings: [
        metric('半高宽', Math.abs(to - from), xu),
        metric('Δ' + name, depth * (zs ?? 1), zu),
        metric('第一交点', from, xu, true),
        metric('第二交点', to, xu, true),
        metric('极值位置', center, s.path ? '采样序号' : '列', true),
      ],
    }
  }
  check(numeric, '需要高度轮廓')
  const calibrated = !!xs && !!zs
  const sx = calibrated ? xs : measured ? 1 : step,
    sz = calibrated ? zs : 1
  const unit = calibrated ? 'mm' : measured && !s.path ? '原始单位' : '相对单位'
  const ids: number[] = [],
    pts: XY[] = []
  for (let i = lo; i <= hi; i++)
    if (valid[i] && Number.isFinite(v[i])) {
      ids.push(i)
      pts.push({ x: x(i) * sx, y: v[i] * sz })
    }
  const sign = Math.sign(pts.at(-1)!.x - pts[0].x)
  const folded = measured && !monotone(s, lo, hi)
  function project(p: XY) {
    let i = 0,
      j = pts.length - 1
    while (j - i > 1) {
      const mid = (i + j) >> 1
      if (sign * (p.x - pts[mid].x) > 0) i = mid
      else j = mid
    }
    const k = ids[i] + ((ids[j] - ids[i]) * (p.x - pts[i].x)) / (pts[j].x - pts[i].x)
    return { x: k, y: p.y / sz }
  }
  if (tool === 'profileLine') {
    const fit = fitLine(pts)
    const readings = [metric('倾角', fit.angle, '°'), ...residuals(fit, unit)]
    if (pts.length >= 3) {
      const band = minimumBand(pts)
      readings.splice(3, 0, metric('最小区域宽度', band.width, unit, true))
      if (draw) readings.push(metric('最小区域倾角', band.angle, '°', true))
    }
    if (!draw) return { guides, readings }
    const trace = folded
      ? pts.map((p, i) => {
          const u = (fit.b.x - fit.a.x) / fit.span,
            v = (fit.b.y - fit.a.y) / fit.span
          const along = (p.x - fit.a.x) * u + (p.y - fit.a.y) * v
          return { x: ids[i], y: (fit.a.y + v * along) / sz }
        })
      : Array.from({ length: 129 }, (_, i) =>
          project({
            x: fit.a.x + ((fit.b.x - fit.a.x) * i) / 128,
            y: fit.a.y + ((fit.b.y - fit.a.y) * i) / 128,
          }),
        )
    guides.paths.push(trace)
    return { guides, readings }
  }
  const fit = fitCircle(pts)
  const trace: XY[] = []
  // Follow the observed arc, not the invisible half of the fitted circle.
  for (let i = 0; draw && i < pts.length; i++) {
    const p = pts[i]
    const d = Math.hypot(p.x - fit.center.x, p.y - fit.center.y)
    if (d) {
      const y = fit.center.y + ((p.y - fit.center.y) * fit.radius) / d
      trace.push(
        folded
          ? { x: ids[i], y: y / sz }
          : project({ x: fit.center.x + ((p.x - fit.center.x) * fit.radius) / d, y }),
      )
    }
  }
  guides.paths.push(trace)
  return {
    guides,
    readings: [
      metric('半径', fit.radius, unit),
      ...residuals(fit, unit),
      metric('圆心 X', fit.center.x, unit, true),
      metric('圆心 ' + name, fit.center.y, unit, true),
    ],
  }
}

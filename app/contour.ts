import { check, type Section } from './model.ts'
import { guidesFor, type Guides } from './profile-tools.ts'
import { median } from './window.ts'
import type { Scale } from './scale.ts'

/** A reference is self-contained. No source paths, extraneous columns or
 * dependency on a second open document. X and Z are raw unless axis=mm. */
export interface Contour {
  axis: 'column' | 'x' | 'mm'
  x: number[]
  z: number[]
  center: boolean
  line?: number
  end?: number
}
export const maxKnots = 4096
export function contourOptions(q: Contour): Contour {
  check(q && typeof q === 'object' && typeof q.center === 'boolean', '请先记录或导入参考截面')
  const { axis, x, z, center, line, end } = q
  check(axis === 'column' || axis === 'x' || axis === 'mm', '参考截面的横坐标无效')
  check(line === undefined || (Number.isSafeInteger(line) && line >= 0), '参考截面行号无效')
  check(
    end === undefined || (line !== undefined && Number.isSafeInteger(end) && end - line >= 3),
    '参考区间无效',
  )
  check(
    Array.isArray(x) &&
      Array.isArray(z) &&
      x.length === z.length &&
      x.length >= 3 &&
      x.length <= maxKnots,
    '参考截面需要 3 到 4,096 个采样点',
  )
  const reverse = x[1] < x[0]
  for (let i = 0; i < x.length; i++) {
    check(Number.isFinite(x[i]) && Number.isFinite(z[i]), '参考截面不能有空洞或无效值')
    if (i) check(reverse ? x[i] < x[i - 1] : x[i] > x[i - 1], '参考截面的 X 必须严格单调')
  }
  return {
    axis,
    x: reverse ? x.slice().reverse() : x.slice(),
    z: reverse ? z.slice().reverse() : z.slice(),
    center,
    ...(line !== undefined && { line }),
    ...(end !== undefined && { end }),
  }
}
export function contourScale(ref: Contour, measured: boolean, scale: Scale) {
  if (ref.axis === 'x') check(measured, '此参考截面需要实测 X')
  if (ref.axis !== 'mm') return { x: 1, z: 1 }
  const x = measured ? scale.x : scale.column,
    z = scale.z
  check(
    x && z && x > 0 && z > 0 && Number.isFinite(x) && Number.isFinite(z),
    '毫米参考截面需要先标定横向与高度',
  )
  return { x, z }
}
export function teachContour(s: Section, pins: number[]): Contour {
  const left = Math.min(...pins),
    right = Math.max(...pins)
  check(
    s.channel === 'height' &&
      Number.isInteger(left) &&
      Number.isInteger(right) &&
      left >= 0 &&
      right < s.values.length,
    '请先选择高度剖面范围',
  )
  check(right - left < maxKnots, '请将参考截面缩小到 4,096 列以内')
  const x: number[] = [],
    z: number[] = []
  for (let col = left; col <= right; col++) {
    check(s.valid[col], '参考截面第 ' + col + ' 列缺测，请缩小范围或换一行')
    x.push(s.x ? s.x[col] : col)
    z.push(s.values[col])
  }
  return contourOptions({ x, z, axis: s.x ? 'x' : 'column', center: false, line: s.line })
}
export const contourAxis = (r: Contour) =>
  r.axis === 'mm' ? 'mm' : r.axis === 'column' ? '列号' : '实测 X'
export function contourLabel(ref: Contour) {
  const source =
    ref.line === undefined
      ? 'CSV'
      : ref.end
        ? ref.line + '–' + (ref.end - 1) + ' 行中位'
        : '第 ' + ref.line + ' 行'
  return [source, ref.x.length + ' 点', contourAxis(ref)].join(' · ')
}
export function contourCsv(source: string): Contour {
  const [header, ...rows] = source.trim().split(/\r?\n/)
  const fields = header.toLowerCase().replace(/\s+/g, '')
  const axis =
    fields === 'x_mm,z_mm' ? 'mm' : fields === 'column,z' ? 'column' : fields === 'x,z' ? 'x' : undefined
  check(axis, '参考 CSV 表头须为 x_mm,z_mm、column,z 或 x,z')
  const x: number[] = [],
    z: number[] = []
  check(rows.length <= maxKnots, '参考截面最多 4,096 行')
  for (const row of rows) {
    const cells = row.split(',').map(t => t.trim())
    check(
      cells.length === 2 && cells.every(v => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v)),
      '参考 CSV 每行需要两个有限数值',
    )
    x.push(Number(cells[0]))
    z.push(Number(cells[1]))
  }
  return contourOptions({ axis, x, z, center: false })
}

/** Compare the measured samples against a piecewise linear reference at
 * their actual abscissas. Never fill missing measurements or extrapolate.
 * The same evaluator is used for raw sweeps and full-width chart previews. */
export function comparator(input: Contour, measured: boolean, scale: Scale, width: number) {
  const ref = contourOptions(input)
  const axes = contourScale(ref, measured, scale)
  const { x, z, axis, center } = ref
  const delta = new Float64Array(width)
  const samples = new Float64Array(width)
  const factor = scale.z ?? 1
  const last = x.length - 1
  return (s: Section, start: number, left: number, draw = false) => {
    let count = 0,
      prev = NaN,
      dir = 0
    const actual = axis !== 'column' && measured
    check(!actual || s.x, '当前行缺少 X')
    delta.fill(NaN)
    for (let i = 0; i < width; i++) {
      const col = start + i
      if (!s.valid[col]) continue
      let p = (actual ? s.x![col] : left + i) * axes.x
      check(Number.isFinite(p), '横坐标无效')
      if (actual && Number.isFinite(prev)) {
        const sign = Math.sign(p - prev)
        check(sign && (!dir || sign === dir), '实测 X 有重复或折返')
        dir = sign
      }
      prev = p
      // The calibrated product 3 * 0.1 and the CSV token 0.3 can differ
      // by one ulp. Snap only arithmetic roundoff at exact reference knots.
      const eps = Number.EPSILON * Math.abs(p) * 4
      if (p < x[0] - eps || p > x[last] + eps) continue
      let a = 0,
        b = last
      while (a + 1 < b) {
        const m = (a + b) >> 1
        if (x[m] <= p) a = m
        else b = m
      }
      if (p !== x[a] && p !== x[b]) {
        if (Math.abs(p - x[a]) <= eps) p = x[a]
        else if (Math.abs(p - x[b]) <= eps) p = x[b]
      }
      const t = (p - x[a]) / (x[b] - x[a])
      const value = p === x[a] ? z[a] : p === x[b] ? z[b] : z[a] * (1 - t) + z[b] * t
      const d = s.values[col] - value / axes.z
      check(Number.isFinite(d), '截面偏差超出数值范围')
      delta[i] = d
      samples[count++] = d
    }
    check(count >= 3, '与参考截面重合的有效点不足 3 个')
    const bias = median(samples, count)
    const shift = center ? bias : 0
    let low = Infinity,
      high = -Infinity,
      lowIndex = 0,
      highIndex = 0,
      sum = 0
    const guides: Guides | undefined = draw ? guidesFor([start, start + width - 1]) : undefined
    for (let i = 0; i < width; i++) {
      const v = (delta[i] - shift) * factor
      if (Number.isNaN(delta[i])) continue
      if (v < low) {
        low = v
        lowIndex = i
      }
      if (v > high) {
        high = v
        highIndex = i
      }
      sum += v * v
      if (guides) {
        if (!i || Number.isNaN(delta[i - 1])) guides.paths.push([])
        guides.paths.at(-1)!.push({ x: start + i, y: s.values[start + i] - delta[i] + shift })
      }
    }
    check(Number.isFinite(sum) && Number.isFinite(bias * factor), '截面偏差超出数值范围')
    const extreme =
      Math.abs(low) > Math.abs(high) || (low === -high && lowIndex < highIndex) ? lowIndex : highIndex
    if (guides) {
      guides.reference = true
      const x = start + extreme,
        y = s.values[x]
      guides.dots.push({ x, y })
      guides.paths.push([
        { x, y },
        { x, y: y - delta[extreme] + shift },
      ])
    }
    return {
      count,
      peak: Math.max(Math.abs(low), Math.abs(high)),
      low,
      high,
      rms: Math.sqrt(sum / count),
      bias: bias * factor,
      extreme,
      lowIndex,
      highIndex,
      guides,
    }
  }
}

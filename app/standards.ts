import { check } from './model.ts'
import { checkedScale, type Scale } from './scale.ts'

export type Axis = keyof Scale
export const axisNames: Record<Axis, string> = {
  column: '列距',
  pitch: '行距',
  x: 'X',
  z: 'Z',
  xyz: 'XYZ',
}
export const standardLimit = 128
export interface Standard {
  // Absolute differences in native sensor units. No screen pitch or
  // previously applied millimetre scale is part of the input.
  span: Scale
  mm: number
  check: boolean
}
export const axisList = (s: Scale) => Object.keys(s) as Axis[]
export function validateStandard(r: Standard, allowed?: Axis[]): Standard {
  check(r && typeof r === 'object' && typeof r.check === 'boolean', '标准件记录不完整')
  check(Number.isFinite(r.mm) && r.mm > 0 && r.mm <= 1e9, '实际长度应大于 0 且不超过 10⁹ mm')
  const span = checkedScale(r.span)
  const axes = axisList(span)
  check(axes.length && (!allowed || axes.every(a => allowed.includes(a))), '标准件的方向与数据不符')
  check(!(span.x && span.column) && (!span.xyz || axes.length === 1), '原始跨度混用了不同坐标系')
  return { span, mm: r.mm, check: r.check }
}
export function lengthOf(span: Scale, s: Scale) {
  const axes = axisList(span)
  if (!axes.length || axes.some(key => !s[key])) return
  return Math.hypot(...axes.map(key => span[key]! * s[key]!))
}
export function errorsFor(rows: Standard[], scale: Scale) {
  const items = rows.map(r => {
    const measured = lengthOf(r.span, scale)
    const error = measured === undefined ? undefined : measured - r.mm
    return {
      ...r,
      measured,
      error: error !== undefined && Math.abs(error) <= 32 * Number.EPSILON * r.mm ? 0 : error,
    }
  })
  function stats(check: boolean) {
    const rows = items.filter(p => p.check === check)
    const errors = rows.flatMap(p => (p.error === undefined ? [] : [Math.abs(p.error)]))
    return {
      total: rows.length,
      count: errors.length,
      rms: errors.length ? Math.hypot(...errors) / Math.sqrt(errors.length) : undefined,
      max: errors.length ? Math.max(...errors) : undefined,
    }
  }
  return { items, fit: stats(false), independent: stats(true) }
}
export const outsideLimit = (
  row: { check: boolean; mm: number; error?: number },
  limit: number | null,
) =>
  row.check &&
  limit !== null &&
  row.error !== undefined &&
  Math.abs(row.error) > limit + 32 * Number.EPSILON * row.mm

// Small (<= 5 columns) least squares. Column normalisation and two
// orthogonalisation passes avoid squaring the condition number. Do not
// invent scales when every observed segment has nearly the same direction.
function solve(columns: number[][], target: number[], keys: Axis[]) {
  const q: number[][] = [],
    n = keys.length
  const r = Array.from({ length: n }, () => new Float64Array(n))
  const dot = (a: number[], b: number[]) => a.reduce((v, x, i) => v + x * b[i], 0)
  const other = (j: number) =>
    keys
      .slice(0, j + 1)
      .map(k => axisNames[k])
      .join('、')
  const scales = columns.map(col => Math.hypot(...col))
  const out: number[] = []
  for (let j = 0; j < n; j++) {
    check(scales[j] > 0 && Number.isFinite(scales[j]), '参考跨度超出范围')
    const col = columns[j].map(v => v / scales[j])
    for (let pass = 0; pass < 2; pass++)
      for (let i = 0; i < j; i++) {
        const d = dot(q[i], col)
        r[i][j] += d
        for (let k = 0; k < col.length; k++) col[k] -= q[i][k] * d
      }
    r[j][j] = Math.hypot(...col)
    check(r[j][j] > 0.001, '无法区分' + other(j) + '，请补充其他方向的标准长度')
    const unit = col.map(v => v / r[j][j])
    q.push(unit)
    out.push(dot(unit, target))
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) out[i] -= r[i][j] * out[j]
    out[i] /= r[i][i]
  }
  return out.map((v, i) => v / scales[i])
}

/** Fit orthogonal per-axis scale factors. Use a squared-length estimate
 * for initialisation, then minimise errors in mm with damped Gauss-Newton.
 * No translation, shear, outlier rejection or estimates from check rows. */
export function fitStandards(records: Standard[]): Scale {
  check(records.length <= standardLimit, '标准件记录过多')
  const rows = records.map(r => validateStandard(r)).filter(r => !r.check)
  check(rows.length, '请先添加标定长度')
  const keys = (Object.keys(axisNames) as Axis[]).filter(k => rows.some(r => r.span[k]))
  const limits = keys.map(k => Math.max(...rows.map(r => r.span[k] ?? 0)))
  const mm = Math.max(...rows.map(r => r.mm))
  const lengths = rows.map(r => r.mm / mm)
  const columns = keys.map((k, j) => rows.map(r => ((r.span[k] ?? 0) / limits[j]) ** 2))
  let squared = solve(
    columns,
    lengths.map(x => x * x),
    keys,
  )
  const inconsistent = '无法得到正的比例，请核对标准长度和方向'
  check(
    squared.every(x => Number.isFinite(x) && x > 0),
    inconsistent,
  )
  const predict = (a: number[]) =>
    lengths.map((_, i) => Math.sqrt(columns.reduce((v, c, j) => v + c[i] * a[j], 0)))
  const loss = (p: number[]) => p.reduce((v, x, i) => v + (x - lengths[i]) ** 2, 0)
  let predicted = predict(squared)
  for (let step = 0; step < 30; step++) {
    const before = loss(predicted)
    if (before < 1e-28) break
    const change = solve(
      columns.map(c => c.map((x, i) => x / predicted[i])),
      lengths.map((v, i) => 2 * (v - predicted[i])),
      keys,
    )
    if (change.every((v, j) => Math.abs(v) <= 1e-12 * squared[j])) break
    let moved = false
    for (let t = 1; t >= 1 / 4096; t /= 2) {
      const next = squared.map((v, j) => v + t * change[j])
      if (!next.every(x => x > 0 && Number.isFinite(x))) continue
      const estimate = predict(next)
      if (loss(estimate) >= before) continue
      squared = next
      predicted = estimate
      moved = true
      break
    }
    if (!moved) {
      check(
        change.every((v, j) => Math.abs(v) <= 1e-6 * squared[j]),
        inconsistent,
      )
      break
    }
    check(step < 29, '拟合未收敛，请核对标准长度')
  }
  const scale: Scale = {}
  keys.forEach((k, j) => (scale[k] = (Math.sqrt(squared[j]) * mm) / limits[j]))
  return checkedScale(scale)
}

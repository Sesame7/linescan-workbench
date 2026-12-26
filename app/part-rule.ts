import { check } from './model.ts'
import type { Processed } from './processing.ts'
import type { Part } from './footprint.ts'
import type { Refinement } from './refinement.ts'

export const dimensions = {
  count: '区域数量',
  length: '长',
  width: '宽',
  height: '高度差',
  span: 'Z 跨度',
  diameter: '拟合直径',
  spacing: '最近中心距',
}
export interface PartRule {
  metric: keyof typeof dimensions
  low: number | null
  high: number | null
}
export function checkedPartRule(r: PartRule, objects: boolean): PartRule {
  check(r && typeof r.metric === 'string' && Object.hasOwn(dimensions, r.metric), '区域判定指标无效')
  const { metric, low, high } = r
  check(!objects || metric !== 'height', '高度差需要基准面')
  check(
    [low, high].every(
      n =>
        n === null ||
        (Number.isFinite(n) &&
          (metric === 'height' || n >= 0) &&
          (metric !== 'count' || Number.isSafeInteger(n))),
    ),
    '判定限值无效',
  )
  check(low !== null || high !== null, '请设定至少一个判定限值')
  check(low === null || high === null || low <= high, '下限不能大于上限')
  return { metric, low, high }
}
function measured(p: Part, others: Part[], key: PartRule['metric']) {
  switch (key) {
    case 'count':
      return others.length
    case 'diameter':
      return p.circle?.diameter ?? NaN
    case 'span':
      return p.high - p.low
    case 'spacing': {
      let closest = Infinity
      for (const o of others)
        if (o.id !== p.id) closest = Math.min(closest, Math.hypot(o.cx - p.cx, o.cy - p.cy))
      return closest === Infinity ? NaN : closest
    }
    default:
      return p[key]
  }
}
export function evaluateParts(r: Processed, step: number, refined?: ReadonlyMap<number, Refinement>) {
  if (!r.rule) return
  const { metric, low, high } = r.rule
  const parts = r.parts.map(p => refined?.get(p.id)?.part ?? p)
  const count = metric === 'count'
  const values = count ? [parts.length + r.omitted] : parts.map(p => measured(p, parts, metric))
  const failed: number[] = []
  let min = Infinity,
    max = -Infinity,
    mean = 0,
    valid = 0
  for (const [i, v] of values.entries()) {
    if (!Number.isFinite(v)) continue
    min = Math.min(min, v)
    max = Math.max(max, v)
    mean += (v - mean) / ++valid
    if ((low !== null && v < low) || (high !== null && v > high)) failed.push(count ? 0 : parts[i].id)
  }
  const incomplete =
    step > 1
      ? '抽样结果'
      : r.settings.direction !== 'objects' && !r.datum
        ? '缺少基准'
        : r.datum && r.datum.source !== 'manual' && r.datum.support < r.datum.total * 0.25
          ? '基准覆盖不足'
          : r.datum?.source === 'manual' && r.datum.rms > r.settings.tolerance
            ? '基准不稳'
            : r.omitted && !count
              ? '区域未列全'
              : !valid || valid !== values.length
                ? '指标不完整'
                : parts.some(p => p.source?.edge)
                  ? '触及边界'
                  : ''
  const verdict = incomplete ? '需复核' : failed.length ? '超限' : '正常'
  return {
    values,
    valid,
    min: valid ? min : NaN,
    max: valid ? max : NaN,
    mean: valid ? mean : NaN,
    failed,
    incomplete,
    verdict,
    unit: count ? '个' : r.axes.unit,
  }
}

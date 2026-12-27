import type { PlaneResult } from './geometry.ts'
import { check, type Bounds, type Dataset } from './model.ts'
import { spatialAxes, type Scale, type Settings } from './scale.ts'
import { checkedBox } from './window.ts'

export interface FlatnessRule {
  limit: number
  minValid: number
}
export interface FlatnessSpec {
  box: Bounds
  rule: FlatnessRule
}
export const normalLimit = 15
export function primaryContact(p: PlaneResult) {
  const pair = p.slab?.contacts
  if (!pair) return
  return Math.abs(pair[0].residual) > Math.abs(pair[1].residual) ? pair[0] : pair[1]
}
export function checkFlatness(
  ds: Dataset,
  settings: Settings,
  scale: Scale,
  spec: FlatnessSpec,
): FlatnessSpec {
  check(ds.defaults.height && ds.kind !== 'points' && ds.kind !== 'profile', '需要高度图')
  const box = checkedBox(ds, spec.box)
  check(box.right - box.left >= 2 && box.bottom - box.top >= 2, '请选择至少两行、两列')
  check(spatialAxes(ds, settings, scale).unit === 'mm', '平面度判定需要完整的空间标定')
  const { limit, minValid } = spec.rule ?? {}
  check(Number.isFinite(limit) && limit > 0, '平面度上限应大于 0')
  check(Number.isFinite(minValid) && minValid > 0 && minValid <= 100, '最低有效率应大于 0 且不超过 100%')
  return { box, rule: { limit, minValid } }
}
export const flatnessDescription = ({ limit, minValid }: FlatnessRule) =>
  '≤ ' + limit + ' mm · 有效率 ≥ ' + minValid + '%'
export interface Assessment extends FlatnessRule {
  status: 'ok' | 'over' | 'review'
  note: string
}
export function zoneWarning(p: PlaneResult) {
  const z = p.slab
  if (!z)
    return p.count < 4
      ? '残差按垂距计算，三个点只能确定平面。'
      : '有效点超过 200 万，请缩小范围测最小区域。'
  if (!z.resolved) return '区域宽度未收敛，接触点对应上界。'
  return z.deviation > normalLimit ? '两法向差异较大，请复核选区是否为单一平面。' : ''
}
export function assessPlane(p: PlaneResult, rule: FlatnessRule): Assessment {
  const z = p.slab
  const review = (note: string): Assessment => ({ ...rule, status: 'review', note })
  const warning = zoneWarning(p)
  if (!z || warning) return review(warning)
  if ((p.count * 100) / p.total < rule.minValid) return review('有效率不足')
  if (z.width > rule.limit && z.lower <= rule.limit) return review('公差落在区域宽度的数值上下界之间。')
  return { ...rule, status: z.width > rule.limit ? 'over' : 'ok', note: '' }
}

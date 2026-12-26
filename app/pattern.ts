import { check, type Dataset, type Region, type Bounds, type Scalar } from './model.ts'
import { findPeaks, peakGaps, regionPosition, grille, BANDS } from './analysis.ts'
import { checkedBox } from './window.ts'

export interface PatternRule {
  along: boolean
  inverted: boolean
  count: number | null
  weak: number | null
  pitch: number | null
  tolerance: number
  minValid: number
}
export interface PatternSpec {
  box: Bounds
  channel: Scalar
  sampleBand: boolean
  rule: PatternRule
}
export const defaultPattern = (along: boolean): PatternRule => ({
  along,
  inverted: false,
  count: null,
  weak: null,
  pitch: null,
  tolerance: 15,
  minValid: 100,
})
export const patternLimits = (q: PatternRule) => q.pitch !== null || q.count !== null || q.weak !== null
export const patternDescription = (q: PatternRule) =>
  [
    q.count !== null ? '主峰 ' + q.count + ' 个' : '',
    q.weak !== null ? '弱峰 ≤ ' + q.weak + ' 个' : '',
    q.pitch !== null ? '间距 ' + q.pitch + (q.along ? ' 行' : ' 列') + ' ±' + q.tolerance + '%' : '',
  ]
    .filter(Boolean)
    .join(' · ') || '自动筛查'
export function presetFor(ds: Dataset, b: Bounds) {
  for (const side of ['left', 'right'] as const)
    for (const [band, c] of BANDS.entries()) {
      const v = grille(ds, side, c)
      if (v && v.left === b.left && v.right === b.right && v.top === b.top && v.bottom === b.bottom)
        return { side, band }
    }
}
export function checkPattern(ds: Dataset, s: PatternSpec): PatternSpec {
  check(s && s.rule && typeof s.rule === 'object', '缺少周期规则')
  const { channel, sampleBand } = s
  const box = checkedBox(ds, s.box, 50_000_000)
  check((channel === 'image' || channel === 'height') && ds.defaults[channel], '缺少周期检测通道')
  const { along, inverted, count, weak, pitch, tolerance, minValid } = s.rule
  check(
    typeof sampleBand === 'boolean' && typeof along === 'boolean' && typeof inverted === 'boolean',
    '周期方向无效',
  )
  check(!sampleBand || (along && channel === 'image' && presetFor(ds, box)), '格栅采样带不匹配')
  const n = along ? box.bottom - box.top : box.right - box.left
  check(n >= 64 && n <= 12000, '检测长度应为 64 至 12,000')
  check(
    count === null || (Number.isInteger(count) && count >= 3 && count <= 12000),
    '主峰数量应为 3 至 12,000 的整数',
  )
  check(weak === null || (Number.isInteger(weak) && weak >= 0 && weak <= 12000), '弱峰上限应为非负整数')
  check(
    pitch === null || (Number.isFinite(pitch) && pitch >= 1 && pitch <= 12000),
    '间距应在 1 至 12,000 之间',
  )
  check(
    Number.isFinite(tolerance) && tolerance >= 0 && tolerance < 100,
    '间距偏差比例应在 0 至 100% 之间，不含 100%',
  )
  check(Number.isFinite(minValid) && minValid >= 0 && minValid <= 100, '有效率应在 0 至 100% 之间')
  return { box, channel, sampleBand, rule: { along, inverted, count, weak, pitch, tolerance, minValid } }
}
export type Pattern = ReturnType<typeof gradePattern>
export function gradePattern(r: Region, rule: PatternRule) {
  const { pitch, count, weak, minValid, tolerance } = rule
  let lo = Infinity,
    hi = -Infinity
  for (const v of r.data)
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v)
      hi = Math.max(hi, v)
    }
  const signal = rule.inverted
    ? Float64Array.from(r.data, v => hi - v)
    : lo < 0
      ? Float64Array.from(r.data, v => v - lo)
      : r.data
  const peaks = findPeaks(signal)
  const gaps = peaks ? peakGaps(peaks, pitch, tolerance) : []
  const changes = gaps.filter(v => v.review)
  const worst = changes.reduce<(typeof changes)[number] | undefined>(
    (a, b) => (!a || Math.abs(b.deviation) > Math.abs(a.deviation) ? b : a),
    undefined,
  )
  const fraction = (100 * r.valid) / r.total
  const missing = r.counts.findIndex(v => v === 0)
  const issue =
    r.data.length < 64 || r.data.length > 12000
      ? '检测长度应为 64 至 12,000'
      : missing >= 0
        ? '信号缺测'
        : fraction < minValid
          ? '有效率不足'
          : !peaks || peaks.main.length < 3
            ? '未检出稳定周期'
            : ''
  const countError = !!peaks && count !== null && peaks.main.length !== count
  const weakError = !!peaks && weak !== null && peaks.weak.length > weak
  const spacingError = pitch !== null && !!changes.length
  const limited = patternLimits(rule)
  const status = issue
    ? 'review'
    : countError || weakError || spacingError
      ? 'over'
      : changes.length
        ? 'review'
        : limited
          ? 'ok'
          : 'info'
  const verdict = { review: '需复核', over: '超限', ok: '正常', info: '未设限' }[status]
  const index =
    missing >= 0
      ? missing
      : worst
        ? Math.round((worst.from + worst.to) / 2)
        : weakError
          ? peaks!.weak[0]
          : undefined
  const where = index === undefined ? undefined : regionPosition(r, index)
  const note = [
    issue,
    peaks ? '主峰 ' + peaks.main.length + (countError ? ' / ' + count : '') : '',
    peaks?.weak.length ? '弱峰 ' + peaks.weak.length + (weakError ? ' / ' + weak : '') : '',
    changes.length ? '间距偏离 ' + changes.length + ' 处' : '',
    peaks ? '周期 ' + peaks.pitch + (r.along ? ' 行' : ' 列') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    peaks,
    rule,
    gaps,
    changes,
    worst,
    where,
    verdict,
    note,
    status: status as 'review' | 'over' | 'ok' | 'info',
    limited,
    issue,
    fraction,
  }
}

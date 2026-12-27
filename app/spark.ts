import { esc, fmt } from './ui.ts'
import type { Summary } from './suite.ts'
import type { HistoryStats } from './history.ts'

export function spark(r: Pick<Summary, 'trend' | 'max' | 'min' | 'total'>, history = false) {
  if (!r.trend?.length || !Number.isFinite(r.max) || !Number.isFinite(r.min)) return ''
  const span = r.max! - r.min!
  if (!Number.isFinite(span)) return ''
  const y = (v: number) => (span ? Math.round(2 + 22 * ((r.max! - v) / span)) : 13)
  const k = 120 / r.trend.length
  if (r.trend.length === r.total) {
    // Single observations can be connected without implying the order of a
    // min/max bucket. Never draw across invalid measurements.
    let path = '',
      dots = ''
    for (const [i, v] of r.trend.entries()) {
      if (!v) continue
      const x = fmt((i + 0.5) * k, 2)
      path += (r.trend[i - 1] ? 'L' : 'M') + x + ' ' + y(v[0])
      if (history)
        dots += `<circle cx="${x}" cy="${y(v[0])}" r="${i === r.trend.length - 1 ? 2 : 1.5}" fill="currentColor"><title>${fmt(v[0], 5)}</title></circle>`
      if (!r.trend[i - 1] && !r.trend[i + 1]) path += 'h0.1'
    }
    const label = history ? '历次均值，末位为本次' : '逐行测量值'
    return `<svg viewBox="0 0 120 26" width="120" height="26" aria-label="${esc(label)}" role="img"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="${path}"/>${dots}</svg>`
  }
  const path = r.trend
    .map((v, i) => (v ? 'M' + fmt((i + 0.5) * k, 2) + ' ' + y(v[0]) + 'V' + (y(v[1]) - 1) : ''))
    .join('')
  return `<svg viewBox="0 0 120 26" width="120" height="26" aria-label="沿扫描行的最小至最大值" role="img"><path fill="none" stroke="currentColor" stroke-width="${Math.max(1, k)}" d="${path}"/></svg>`
}
export function historySpark(a: HistoryStats) {
  const values = a.series.filter((v): v is number => v !== undefined)
  if (!values.length) return '—'
  return spark(
    {
      total: a.series.length,
      max: Math.max(...values),
      min: Math.min(...values),
      trend: a.series.map(v => (v === undefined ? null : [v, v])),
    },
    true,
  )
}

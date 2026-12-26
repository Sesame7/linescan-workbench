import { Zip, ZipDeflate } from 'fflate'
import { check } from './model.ts'
import { row, csvBlob } from './csv.ts'
import { esc, fmt } from './ui.ts'
import { references, signs } from './surface.ts'
import { dimensions } from './part-rule.ts'
import { seriesTools } from './series.ts'
import { patternDescription } from './pattern.ts'
import type { Plan } from './plan.ts'
import {
  decision,
  tally,
  statusText,
  toJSON,
  names,
  runSchema,
  type Run,
  type Summary,
  type Decision,
  type Suite,
} from './suite.ts'

export function limits(low: number | null, high: number | null, unit: string) {
  if (low === null && high === null) return '未设限'
  return (
    (low === null ? '≤ ' + high : high === null ? '≥ ' + low : low + ' – ' + high) +
    (unit ? ' ' + unit : '')
  )
}
export function description(p: Plan) {
  const a = p.action
  if (a.kind === 'pattern') return patternDescription(a.spec.rule)
  if (a.kind === 'timing')
    return [
      a.spec.interval
        ? a.spec.interval + (a.spec.native ? ' 刻度' : ' µs')
        : a.spec.native
          ? '内置时序'
          : '',
      a.spec.pulses ? a.spec.pulses + ' 脉冲/行' : '',
      '允许 ±' + a.spec.tolerance + '%',
    ]
      .filter(Boolean)
      .join(' · ')
  if (a.kind === 'alignment')
    return (
      '目标 ' +
      p.settings.offset +
      ' 行 · ' +
      (a.spec.tolerance === null ? '未设限' : '允许 ±' + a.spec.tolerance + ' 行') +
      ' · ' +
      a.spec.windows +
      ' 窗'
    )
  if (a.kind === 'series')
    return [
      seriesTools[a.spec.tool],
      limits(a.rule.low, a.rule.high, p.unit),
      a.rule.consecutive > 1 ? '连续 ' + a.rule.consecutive + ' 行' : '',
      a.spec.tracking ? '跟踪 ±' + a.spec.tracking.radius + ' 列' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  if (a.kind === 'surface')
    return [
      a.spec.peer?.name ?? references[a.spec.baseline],
      signs[a.spec.sign],
      a.spec.tolerance === null ? '自动筛查' : a.spec.tolerance + ' ' + p.unit,
      '最少 ' + a.spec.minimum + ' px',
    ].join(' · ')
  if (a.kind === 'inspection')
    return [
      p.input.image ? '曝光 ' + a.criteria.exposure + '%' : '',
      p.input.image ? '相对细节 ' + a.criteria.detail + '%' : '',
      p.input.height ? '有效率 ' + a.criteria.coverage + '%' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  const rule = a.params.rule
  return !rule
    ? '点云处理 · ' + p.unit
    : dimensions[rule.metric] +
        ' · ' +
        limits(rule.low, rule.high, rule.metric === 'count' ? '个' : p.unit)
}
export const asValue = (v?: number, unit?: string) =>
  Number.isFinite(v) ? fmt(v, 5) + (unit ? ' ' + unit : '') : '—'
export const location = (r: Summary) =>
  r.line === undefined ? '' : '行 ' + r.line + (r.col !== undefined ? ' · 列 ' + r.col : '')
export const historyText = (run: Run) =>
  JSON.stringify(run, (key, v) => (key === 'csv' ? undefined : v)) + '\n'
const signature = (s: Suite) => {
  const q = structuredClone(s.tasks)
  for (const { plan: p } of q) {
    p.version = ''
    const a = p.action
    if (!p.allLines) continue
    if (a.kind === 'series') a.spec.end = 0
    if (a.kind === 'surface' || a.kind === 'alignment' || a.kind === 'pattern') a.spec.box.bottom = 0
  }
  return JSON.stringify(q)
}
export interface Comparison {
  time: string
  groups: ({ status: Decision; mean?: number }[] | null)[]
}
/** The manifest contains no source blobs. Never execute its plans. A history
 * match requires the same checks and a unique name on both sides. */
export function readHistory(run: Run, text: string): Comparison {
  check(text.length <= 64 * 1024 * 1024, '历史记录过大')
  let data: Run
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法解析历史记录')
  }
  const issue = '历史记录无效'
  check(
    data?.schema === runSchema &&
      data.suite &&
      Array.isArray(data.suite.tasks) &&
      Array.isArray(data.groups) &&
      data.groups.length <= 5000 &&
      typeof data.time === 'string' &&
      Number.isFinite(Date.parse(data.time)),
    issue,
  )
  let matches = false
  try {
    matches = signature(run.suite) === signature(data.suite)
  } catch {
    throw new Error(issue)
  }
  check(matches, '历史记录中的检测条件不同')
  const index = new Map<string, number>()
  data.groups.forEach((g, i) => {
    check(
      typeof g?.name === 'string' && Array.isArray(g.items) && g.items.length === run.suite.tasks.length,
      issue,
    )
    index.set(g.name, index.has(g.name) ? -1 : i)
  })
  const used = new Set<string>(),
    duplicated = new Set<string>()
  for (const g of run.groups) {
    if (used.has(g.name)) duplicated.add(g.name)
    used.add(g.name)
  }
  const groups = run.groups.map(g => {
    const id = run.groups.length === 1 && data.groups.length === 1 ? 0 : index.get(g.name)
    if (duplicated.has(g.name) || id === undefined || id < 0) return null
    return data.groups[id].items.map(r => {
      check(typeof r?.status === 'string' && Object.hasOwn(statusText, r.status), issue)
      return {
        status: r.status,
        mean: typeof r.mean === 'number' && Number.isFinite(r.mean) ? r.mean : undefined,
      }
    })
  })
  check(groups.some(Boolean), '未找到可唯一对应的历史数据组')
  return { time: new Date(data.time).toISOString(), groups }
}
export function change(r: Summary, old?: Comparison, i = 0, j = 0) {
  const last = old?.groups[i]?.[j]
  if (!last) return ''
  const d = Number.isFinite(last.mean) && Number.isFinite(r.mean) ? r.mean! - last.mean! : undefined
  return (
    [
      last.status === r.status ? '' : statusText[last.status] + ' → ' + statusText[r.status],
      d === undefined ? '' : 'Δ ' + (d > 0 ? '+' : '') + asValue(d, r.unit),
    ]
      .filter(Boolean)
      .join(' · ') || '状态不变'
  )
}
export function summaryCSV(run: Run, old?: Comparison) {
  const lines = [
    row([
      'time_utc',
      'suite',
      'group_index',
      'group',
      'frame_only',
      'group_status',
      'task_index',
      'task',
      'kind',
      'status',
      'metric',
      'unit',
      'min',
      'mean',
      'max',
      'valid',
      'total',
      'outside',
      'note',
      'scan_line',
      'col',
      'frame',
      'row',
      'sample_step',
      'condition',
      'detail_csv',
      'workbench_version',
      ...(old ? ['previous_time_utc', 'previous_status', 'previous_mean', 'delta_mean'] : []),
    ]),
  ]
  run.groups.forEach((g, i) => {
    const overall = decision(g.items)
    g.items.forEach((r, j) => {
      const { name, plan } = run.suite.tasks[j],
        last = old?.groups[i]?.[j]
      lines.push(
        row([
          run.time,
          run.suite.name,
          i + 1,
          g.name,
          g.args.solo,
          statusText[overall],
          j + 1,
          name,
          plan.action.kind,
          statusText[r.status],
          r.metric,
          r.unit,
          r.min,
          r.mean,
          r.max,
          r.valid,
          r.total,
          r.over,
          r.note,
          r.line,
          r.col,
          r.frame,
          r.row,
          r.step,
          description(plan),
          r.csv ? detailName(i, j) : '',
          run.version,
          ...(old
            ? [
                old.time,
                last ? statusText[last.status] : '',
                last?.mean,
                last?.mean === undefined || r.mean === undefined ? undefined : r.mean - last.mean,
              ]
            : []),
        ]),
      )
    })
  })
  return csvBlob(lines)
}
const detailName = (i: number, j: number) =>
  'details/' + String(i + 1).padStart(4, '0') + '-' + String(j + 1).padStart(2, '0') + '.csv'
export function spark(r: Summary) {
  if (!r.trend?.length || !Number.isFinite(r.max) || !Number.isFinite(r.min)) return ''
  const span = r.max! - r.min!
  const y = (v: number) => (span ? Math.round(2 + (22 * (r.max! - v)) / span) : 13)
  const k = 120 / r.trend.length
  const path = r.trend
    .map((v, i) => (v ? 'M' + fmt((i + 0.5) * k, 2) + ' ' + y(v[0]) + 'V' + (y(v[1]) - 1) : ''))
    .join('')
  return `<svg viewBox="0 0 120 26" width="120" height="26" aria-label="沿扫描行的最小至最大值" role="img"><path fill="none" stroke="currentColor" stroke-width="${Math.max(1, k)}" d="${path}"/></svg>`
}
const badge = (d: Decision) => `<b class="${d}">${statusText[d]}</b>`
const countText = (run: Run) =>
  Object.entries(tally(run))
    .filter(([, n]) => n)
    .map(([key, n]) => `${badge(key as Decision)} ${n}`)
    .join('　')
function reportRows(run: Run, i: number, old?: Comparison) {
  const g = run.groups[i]
  const rows = g.items
    .map((r, j) => {
      const item = run.suite.tasks[j]
      const coverage = r.total ? fmt((100 * r.valid!) / r.total, 2) + '%' : ''
      return `<tr><td>${esc(item.name)}<small>${esc(r.metric ?? '')}${r.unit ? ' · ' + esc(r.unit) : ''}</small></td>
    <td>${badge(r.status)}<small>${esc(r.note)}</small></td>
    <td class="num">${fmt(r.min, 5)}</td><td class="num">${fmt(r.mean, 5)}</td><td class="num">${fmt(r.max, 5)}</td>
    <td>${coverage || '—'}<small>${esc(location(r))}</small></td><td>${spark(r)}</td>
    ${old ? '<td>' + esc(change(r, old, i, j) || '—') + '</td>' : ''}</tr>`
    })
    .join('')
  return `<section><h3>${i + 1}. ${esc(g.name)} ${badge(decision(g.items))}</h3>
    <table class="measures"><thead><tr><th>检测项</th><th>结果</th><th class="num">最小</th><th class="num">均值</th><th class="num">最大</th><th>有效率 / 定位</th><th>趋势</th>${old ? '<th>历史对照</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></section>`
}
export const skipped = (run: Run) =>
  run.groups.reduce((s, g) => s + g.items.filter(r => r.detailSkipped).length, 0)
export function reportHTML(run: Run, old?: Comparison) {
  const heading = esc(run.suite.name)
  const rules = run.suite.tasks
    .map(
      t =>
        `<tr><td>${esc(t.name)}</td><td>${names[t.plan.action.kind]}</td><td>${esc(description(t.plan))}</td></tr>`,
    )
    .join('')
  const omitted = skipped(run)
  return `<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · 检测报告</title>
  <style>*{box-sizing:border-box}body{margin:0 auto;max-width:1060px;padding:30px 24px 48px;color:#183438;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
  header{border-top:4px solid #0c796a;padding:14px 0 10px}h1,h3{margin:6px 0 12px;overflow-wrap:anywhere}h3{font-size:16px}h3 b{margin-left:12px;font-size:13px}
  .ok,svg{color:#087664}.review{color:#93580d}.over,.error{color:#ac3d21}.skip,.info,small,p,footer,th{color:#54686d}small{display:block;font-size:12px}
  table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:7px 10px;border-bottom:1px solid #dce6e5;max-width:22em;overflow-wrap:anywhere}th{background:#edf5f3;font-weight:500;font-size:12px}
  .measures{table-layout:fixed;min-width:810px}.measures th:nth-child(2){width:17%}.measures th.num{width:10%}svg{width:100%;max-width:120px}
  .num{text-align:right}section{margin-top:23px;overflow:auto}footer{font-size:12px;margin-top:32px}tr{break-inside:avoid}
  @media print{@page{size:A4 landscape;margin:15mm}body{padding:0;font-size:12px}section{overflow:visible;break-inside:avoid}td,th{padding:5px}small{font-size:11px}}
  @media(max-width:540px){body{padding:16px}h1{font-size:22px}table{min-width:630px}}</style>
  <header><small>LineScan Workbench　v${esc(run.version)}　·　${esc(run.time)}</small>
  <h1>${heading}　检测报告</h1><strong>${run.groups.length} 组 / ${run.suite.tasks.length} 项</strong>　　 ${countText(run)}
  ${old ? '<p>历史对照　' + esc(old.time) + '　·　Δ 为本次均值减去上次均值</p>' : ''}</header>
  ${run.groups.map((_, i) => reportRows(run, i, old)).join('')}
  <section><h3>检测条件</h3><table><thead><tr><th>检测项</th><th>类型</th><th>条件</th></tr></thead><tbody>${rules}</tbody></table></section>
  <footer>行列从 0 开始。趋势按原始行序显示各段最小值至最大值。单组内任一项超限即标为超限，其他未完成或需复核项独立保留。${omitted ? '有 ' + omitted + ' 项仅留摘要。' : ''}</footer></html>`
}
export async function archive(
  run: Run,
  old?: Comparison,
  progress?: (n: number, total: number) => void,
) {
  const files: [string, Blob][] = [
    ['report.html', new Blob([reportHTML(run, old)])],
    ['summary.csv', summaryCSV(run, old)],
    ['suite.lsw.json', new Blob([toJSON(run.suite)])],
    ['run.json', new Blob([historyText(run)])],
  ]
  if (old) files.push(['previous.json', new Blob([JSON.stringify(old)])])
  run.groups.forEach((g, i) =>
    g.items.forEach((r, j) => {
      if (r.csv) files.push([detailName(i, j), r.csv])
    }),
  )
  const parts: BlobPart[] = []
  let error: Error | null = null
  const zip = new Zip((err, bytes) => {
    if (err) error = err
    else parts.push(bytes as Uint8Array<ArrayBuffer>)
  })
  let last = performance.now(),
    n = 0
  for (const [name, file] of files) {
    const entry = new ZipDeflate(name, { level: 3 })
    zip.add(entry)
    for (let offset = 0; offset < file.size; offset += 256 * 1024) {
      entry.push(new Uint8Array(await file.slice(offset, offset + 256 * 1024).arrayBuffer()))
      if (error) throw error
      if (performance.now() - last > 32) {
        await new Promise<void>(r => setTimeout(r, 0))
        progress?.(n, files.length)
        last = performance.now()
      }
    }
    entry.push(new Uint8Array(), true)
    n++
  }
  zip.end()
  if (error) throw error
  progress?.(n, files.length)
  return new Blob(parts, { type: 'application/zip' })
}

import { sourceFields, sourceLabel, sourceValues } from './provenance.ts'
import { pack } from './pack.ts'
import { pictureCount, pictureCSS, pictureKey, reportFigures, rasterLocation } from './report-figures.ts'
import { check } from './model.ts'
import { row, csvBlob } from './csv.ts'
import { poses } from './point-pair.ts'
import { imageResult, scoreColumns, scoreCells } from './scores.ts'
import { evaluationCSV, evaluationTable } from './mask-report.ts'
import { esc, fmt } from './ui.ts'
import { references, signs } from './surface.ts'
import { dimensions } from './part-rule.ts'
import { seriesTools, levelLabel } from './series.ts'
import { displayLabel } from './locale.ts'
import { contourLabel } from './contour.ts'
import { laserDescription } from './laser.ts'
import { patternDescription } from './pattern.ts'
import { flatnessDescription } from './flatness.ts'
import { windowAction, type Plan } from './plan.ts'
import { featureDescription, heightUnit } from './feature.ts'
import {
  decision,
  tally,
  statusText,
  toJSON,
  names,
  runSchema,
  product,
  sequence,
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
  try {
    return condition(p)
  } catch {
    return '参数无效'
  }
}
function condition(p: Plan) {
  const a = p.action
  if (a.kind === 'register') {
    const q = a.spec
    return [
      q.reference,
      poses[q.method],
      q.tolerance === null
        ? '未设限'
        : '≤ ' + q.tolerance + ' ' + displayLabel(p.unit) + ' · 双向 ≥ ' + q.minCoverage + '%',
    ].join(' · ')
  }
  if (a.kind === 'laser') return laserDescription(a.spec)
  if (a.kind === 'feature')
    return featureDescription(a.spec) + (a.spec.height ? ' ' + heightUnit(p.scale) : '')
  if (a.kind === 'pattern') return patternDescription(a.spec.rule)
  if (a.kind === 'flatness') return flatnessDescription(a.spec.rule)
  if (a.kind === 'timing')
    return [
      a.spec.interval
        ? a.spec.interval + (a.spec.native === true ? ' 刻度' : ' µs')
        : a.spec.native
          ? '内置时序'
          : '',
      a.spec.pulses ? a.spec.pulses + ' 脉冲/行' : '',
      '允许 ±' + a.spec.tolerance + '%',
      a.spec.sampling?.kind === 'ply'
        ? '实测点云 mm'
        : a.spec.sampling
          ? '等距 ' + a.spec.sampling.pitch + ' mm · 取样偏差 ≤ ' + a.spec.sampling.tolerance + ' mm'
          : '',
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
      a.spec.contour
        ? contourLabel(a.spec.contour) + (a.spec.contour.center ? ' · 扣除中位差' : ' · 直接比较')
        : '',
      a.spec.seam
        ? (a.spec.seam.sign === 1 ? '正向' : '负向') +
          ' · ' +
          levelLabel(a.spec.tool) +
          ' ' +
          a.spec.seam.level +
          ' mm'
        : '',
      limits(a.rule.low, a.rule.high, displayLabel(p.unit)),
      a.rule.consecutive > 1 ? '连续 ' + a.rule.consecutive + ' 行' : '',
      a.spec.tracking ? '跟踪 ±' + a.spec.tracking.radius + ' 列' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  if (a.kind === 'surface')
    return [
      a.spec.peer?.name ?? references[a.spec.baseline],
      ...(a.spec.peer?.pass ? ['过车配准'] : []),
      ...(a.spec.peer?.block
        ? [
            a.spec.peer.block +
              ' × ' +
              a.spec.peer.block +
              ' 中位数' +
              (a.spec.peer.center ? ' · 扣除中位差' : ''),
          ]
        : []),
      a.spec.model ? '训练图 ' + a.spec.model.sources.length + ' 张' : signs[a.spec.sign],
      a.spec.tolerance === null ? '自动筛查' : a.spec.tolerance + ' ' + displayLabel(p.unit),
      '最少 ' + a.spec.minimum + (a.spec.peer?.block ? ' 块' : ' px'),
      ...(a.spec.ridge
        ? ['背景距 ' + a.spec.ridge.radius + ' px', '跨度 ≥ ' + a.spec.ridge.span + ' px']
        : []),
    ].join(' · ')
  if (a.kind === 'inspection')
    return [
      p.input.image ? '曝光 ' + a.criteria.exposure + '%' : '',
      p.input.image ? '相对细节 ' + a.criteria.detail + '%' : '',
      p.input.height ? '有效率 ' + a.criteria.coverage + '%' : '',
      a.criteria.stripe != null ? '固定窄条 ' + a.criteria.stripe + '%' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  const rule = a.params.rule
  return !rule
    ? '点云处理 · ' + displayLabel(p.unit)
    : dimensions[rule.metric] +
        ' · ' +
        limits(rule.low, rule.high, rule.metric === 'count' ? '个' : displayLabel(p.unit))
}
export const asValue = (v?: number, unit?: string) =>
  Number.isFinite(v) ? fmt(v, 5) + (unit ? ' ' + unit : '') : '—'
export const location = (r: Summary) =>
  [rasterLocation(r), sourceLabel(r.source)].filter(Boolean).join(' · ')
export const historyText = (run: Run) =>
  JSON.stringify(run, (key, v) =>
    key === 'csv' || key === 'npz' || key === 'ply' || key === 'photo' ? undefined : v,
  ) + '\n'
const signature = (s: Suite) => {
  const q = structuredClone(s.tasks)
  for (const task of q) {
    // Display titles may differ across languages. Require the same ordered
    // checks, generation dependencies, input layouts, settings and limits.
    task.name = ''
    const p = task.plan
    p.version = ''
    const a = p.action
    if (!p.allLines) continue
    if (a.kind === 'series') a.spec.end = 0
    if (windowAction(a)) a.spec.box.bottom = 0
  }
  return JSON.stringify([s.schema, q])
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
  const edges = run.groups.some(g => g.items.some(r => r.edgeColumns))
  const centers = run.groups.some(g => g.items.some(r => r.centerOnly))
  const linked = run.suite.schema === sequence
  const mapped = linked || run.groups.some(g => g.items.some(r => r.source))
  const learned = run.suite.tasks.some(t => t.plan.action.kind === 'surface' && t.plan.action.spec.model)
  const audited = run.groups.some(g => g.items.some(r => r.score || r.maskIssue))
  const profiles = run.suite.tasks.some(
    ({ plan: { action: a } }) =>
      a.kind === 'laser' || (a.kind === 'timing' && a.spec.sampling && !a.spec.sampling.kind),
  )
  const scans = run.suite.tasks.some(
    ({ plan: { action: a } }) => a.kind === 'timing' && a.spec.sampling?.kind === 'ply',
  )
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
      ...(linked ? ['source_task'] : []),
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
      ...(edges ? ['edge_a_column', 'edge_b_column'] : []),
      ...(centers ? ['window_center_only'] : []),
      'frame',
      'row',
      ...(mapped ? sourceFields : []),
      'sample_step',
      'condition',
      'detail_csv',
      ...(profiles ? ['profile_npz'] : []),
      ...(scans ? ['scan_ply'] : []),
      'workbench_version',
      ...(learned ? ['training_image'] : []),
      ...(audited ? ['mask_result', ...scoreColumns, 'mask_error'] : []),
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
          ...(linked ? [run.suite.tasks[j].from ?? ''] : []),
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
          ...(edges ? (r.edgeColumns ?? ['', '']) : []),
          ...(centers ? [r.centerOnly ? 1 : ''] : []),
          r.frame,
          r.row,
          ...(mapped ? sourceValues(r.source) : []),
          r.step,
          description(plan),
          r.csv ? detailName(i, j) : '',
          ...(profiles ? [r.npz ? detailName(i, j).replace('.csv', '.npz') : ''] : []),
          ...(scans ? [r.ply ? detailName(i, j).replace('.csv', '.ply') : ''] : []),
          run.version,
          ...(learned ? [r.seenTraining] : []),
          ...(audited ? [imageResult(r.score), ...scoreCells(r.score), r.maskIssue] : []),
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
  if (r.trend.length === r.total) {
    // Single observations can be connected without implying the order of a
    // min/max bucket. Never draw across invalid measurements.
    let path = ''
    for (const [i, v] of r.trend.entries()) {
      if (!v) continue
      path += (r.trend[i - 1] ? 'L' : 'M') + fmt((i + 0.5) * k, 2) + ' ' + y(v[0])
      if (!r.trend[i - 1] && !r.trend[i + 1]) path += 'h0.1'
    }
    return `<svg viewBox="0 0 120 26" width="120" height="26" aria-label="逐行测量值" role="img"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="${path}"/></svg>`
  }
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
function reportRows(run: Run, old?: Comparison) {
  const single = run.suite.tasks.length === 1
  const trends = run.groups.some(g => g.items.some(r => r.trend?.length))
  const table = (title: string, body: string) => `<section><h3>${title}</h3>
 <table class="measures"><thead><tr><th>${single ? '数据组' : '检测项'}</th><th>结果</th><th class="num">最小</th><th class="num">均值</th><th class="num">最大</th><th>有效率 / 定位</th>${trends ? '<th>趋势</th>' : ''}${old ? '<th>历史对照</th>' : ''}</tr></thead><tbody>${body}</tbody></table></section>`
  const html = run.groups
    .map((g, i) => {
      const body = g.items
        .map((r, j) => {
          const item = run.suite.tasks[j]
          const coverage = r.total ? fmt((100 * r.valid!) / r.total, 2) + '%' : ''
          const key = typeof r.photo === 'object' ? pictureKey(i, j) : ''
          const link = key ? ` <a href="#crop-${key}">局部图 ↘</a>` : ''
          return `<tr${key ? ' id="row-' + key + '"' : ''}><td>${esc(single ? (g.displayName ?? g.name) : item.name)}<small>${esc(r.metric ?? '')}${r.unit ? ' · ' + esc(r.unit) : ''}</small></td>
     <td>${badge(r.status)}<small>${esc(r.note)}</small></td>
     <td class="num">${fmt(r.min, 5)}</td><td class="num">${fmt(r.mean, 5)}</td><td class="num">${fmt(r.max, 5)}</td>
     <td>${coverage || '—'}<small>${esc(location(r))}${link}</small></td>${trends ? `<td>${spark(r)}</td>` : ''}
     ${old ? '<td>' + esc(change(r, old, i, j) || '—') + '</td>' : ''}</tr>`
        })
        .join('')
      return single
        ? body
        : table(`${i + 1}. ${esc(g.displayName ?? g.name)} ${badge(decision(g.items))}`, body)
    })
    .join('')
  return single ? table(esc(run.suite.tasks[0].name), html) : html
}
export const skipped = (run: Run) =>
  run.groups.reduce((s, g) => s + g.items.filter(r => r.detailSkipped).length, 0)
export function reportHTML(run: Run, old?: Comparison) {
  const masks = evaluationTable(run)
  const heading = esc(run.suite.name)
  const rules = run.suite.tasks
    .map(
      t =>
        `<tr><td>${esc(t.name)}</td><td>${t.from ? product(run.suite.tasks[0].plan) + ' · ' : ''}${names[t.plan.action.kind]}</td><td>${esc(description(t.plan))}</td></tr>`,
    )
    .join('')
  const omitted = skipped(run)
  const pictures = reportFigures(run),
    counts = pictureCount(run)
  return `<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';${pictures ? 'img-src data:;' : ''}style-src 'unsafe-inline';base-uri 'none';form-action 'none'">
  <meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading} · 检测报告</title>
  <style>*{box-sizing:border-box}body{margin:0 auto;max-width:1060px;padding:30px 24px 48px;color:#183438;font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
  header{border-top:4px solid #0c796a;padding:14px 0 10px}h1,h3{margin:6px 0 12px;overflow-wrap:anywhere}h3{font-size:16px}h3 b{margin-left:12px;font-size:13px}
  .ok,svg{color:#087664}.review{color:#93580d}.over,.error{color:#ac3d21}.skip,.info,small,p,footer,th{color:#54686d}small{display:block;font-size:12px}
  table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:7px 10px;border-bottom:1px solid #dce6e5;max-width:22em;overflow-wrap:anywhere}th{background:#edf5f3;font-weight:500;font-size:12px}
  .measures{table-layout:fixed;min-width:810px}.measures th:nth-child(2){width:17%}.measures th.num{width:10%}svg{width:100%;max-width:120px}
  .num{text-align:right}section{margin-top:23px;overflow:auto}footer{font-size:12px;margin-top:32px}tr{break-inside:avoid}
  @media print{@page{size:A4 landscape;margin:15mm}body{padding:0;font-size:12px}section{overflow:visible;break-inside:avoid}td,th{padding:5px}small{font-size:11px}}
  @media(max-width:540px){body{padding:16px}h1{font-size:22px}table{min-width:630px}}${pictures ? pictureCSS : ''}</style>
  <header><small>LineScan Workbench　v${esc(run.version)}　·　${esc(run.time)}</small>
  <h1>${heading}　检测报告</h1><strong>${run.groups.length} 组 / ${run.suite.tasks.length} 项</strong>　　 ${countText(run)}
  ${counts ? `<small>${counts}</small>` : ''}
  ${old ? '<p>历史对照　' + esc(old.time) + '　·　Δ 为本次均值减去上次均值</p>' : ''}</header>
  ${masks ? `<section><h3>参考掩膜核对</h3>${masks}</section>` : ''}
  ${reportRows(run, old)}
  ${pictures}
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
  const masks = evaluationCSV(run)
  if (masks) files.push(['evaluation.csv', masks])
  run.groups.forEach((g, i) =>
    g.items.forEach((r, j) => {
      if (r.csv) files.push([detailName(i, j), r.csv])
      if (r.npz) files.push([detailName(i, j).replace('.csv', '.npz'), r.npz])
      if (r.ply) files.push([detailName(i, j).replace('.csv', '.ply'), r.ply])
    }),
  )
  return pack(files, progress)
}

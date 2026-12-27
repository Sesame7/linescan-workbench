import { check, groupLabel, lineCount, message, recordAt, type Dataset, type Options } from './model.ts'
import { Engine } from './data.ts'
import { reportImage } from './report-images.ts'
import { acquired, acquiredPoint } from './provenance.ts'
import { register, registrationStatus } from './registration.ts'
import { registrationCSV } from './registration-output.ts'
import { measured, checkedRegister } from './point-pair.ts'
import { readPlan, type Plan } from './plan.ts'
import { sweep } from './sweep.ts'
import { alignChannels, alignmentStatus, alignmentCSV } from './alignment.ts'
import { inspectTiming } from './timing.ts'
import { getRegion } from './analysis.ts'
import { gradePattern } from './pattern.ts'
import { regionCSV } from './region-output.ts'
import { grade, interval, INVALID, seriesLocation, type Grade } from './series.ts'
import { seriesCSV } from './series-output.ts'
import { inspectSurface, surfaceStatus } from './surface.ts'
import { locateFeatures, heightUnit } from './feature.ts'
import { traceLaser, frameBox, laserLayout } from './laser.ts'
import { laserCSV, laserNPZ } from './laser-output.ts'
import { featureCSV } from './feature-output.ts'
import { surfaceCSV } from './surface-output.ts'
import { countsOf, pixelSummary } from './scores.ts'
import { displayLabel, lineLabel } from './locale.ts'
import { inspectScan, causes, primaryFinding } from './inspection.ts'
import { inspectionCSV } from './report.ts'
import { centerColumn } from './stripes.ts'
import { makeCloud } from './cloud.ts'
import { cloudAxes, spatialAxes } from './scale.ts'
import { planeInBox } from './plane.ts'
import { primaryContact } from './flatness.ts'
import { planeReadings } from './dimensions.ts'
import { measurementCSV } from './measurement-csv.ts'
import { processPoints } from './processing.ts'
import { evaluateParts, dimensions } from './part-rule.ts'
import { partsCSV } from './process-output.ts'
import { csvBlob } from './csv.ts'
import {
  maxTasks,
  sequence,
  checkOrder,
  readNext,
  product,
  type BatchJob,
  type Choice,
  type BatchGroup,
  type Summary,
} from './suite.ts'
import type { Progress } from './window.ts'

/** One group, one previous geometry. Only the rule may vary. Do not retain
 * clouds and scan buffers when switching between measurement types. */
interface Pass {
  last?:
    | { kind: 'series'; key: string; series: import('./series.ts').Series }
    | {
        kind: 'processing'
        key: string
        cloud: import('./model.ts').Cloud
        result: import('./processing.ts').Processed
      }
}

function trend(g: Grade) {
  const n = Math.min(120, g.count)
  const out: Summary['trend'] = []
  for (let j = 0; j < n; j++) {
    const end = Math.floor(((j + 1) * g.count) / n)
    let lo = Infinity,
      hi = -Infinity
    for (let i = Math.floor((j * g.count) / n); i < end; i++)
      if (g.state[i] !== INVALID) {
        lo = Math.min(lo, g.values[i])
        hi = Math.max(hi, g.values[i])
      }
    out.push(lo <= hi ? [lo, hi] : null)
  }
  return out
}
function position(ds: Dataset, line: number | undefined, offset?: number) {
  if (line === undefined) return {}
  return {
    line,
    ...recordAt(ds, line, offset),
    ...(ds.cut && { source: acquired(ds.cut, line, offset) }),
  }
}
const combined = (list: (string | false | undefined | 0)[]) => list.filter(Boolean).join(' · ')
async function cloudSummary(
  e: Engine,
  p: Plan,
  settings: Options,
  step: Progress,
  details: boolean,
  pass: Pass,
): Promise<Summary> {
  const a = p.action
  check(a.kind === 'processing', '缺少点云参数')
  const ds = e.active,
    area = a.area ?? { top: 0, bottom: lineCount(ds), left: 0, right: ds.cols }
  const { rule, ...params } = a.params
  const key = JSON.stringify([p.settings, p.scale, area, params])
  if (pass.last?.kind !== 'processing' || pass.last.key !== key) {
    pass.last = undefined
    const cloud = await makeCloud(e, area, settings, (d, t) => step((30 * d) / Math.max(1, t), 100))
    const grid = cloud.origin ? { origin: cloud.origin, step: cloud.step, area } : undefined
    const result = await processPoints(
      { xyz: cloud.xyz, grid, axes: cloudAxes(ds, settings, p.scale), params },
      d => step(30 + 0.7 * d, 100),
    )
    pass.last = { kind: 'processing', key, cloud, result }
  }
  const c = pass.last.cloud
  const r = { ...pass.last.result, rule }
  const g = evaluateParts(r, c.step),
    part = r.parts[(g?.failed[0] ?? 1) - 1]
  const line = part && c.origin ? c.origin[2 * part.peak + 1] : undefined
  const col = part && c.origin ? c.origin[2 * part.peak] : undefined
  const n = r.parts.length + r.omitted
  const unreliable = c.step > 1 || (!r.datum && a.params.direction !== 'objects') || !!g?.incomplete
  return {
    status: unreliable ? 'review' : g ? (g.failed.length ? 'over' : 'ok') : 'info',
    metric: r.rule ? dimensions[r.rule.metric] : '区域数量',
    unit: g?.unit ?? '个',
    min: g ? g.min : n,
    max: g ? g.max : n,
    mean: g ? g.mean : n,
    step: c.step,
    valid: g?.valid,
    total: g?.values.length,
    over: g?.failed.length,
    note: combined([
      n + ' 个区域',
      g?.incomplete || (c.step > 1 ? '抽样 ×' + c.step : unreliable ? '缺少基准' : ''),
      g?.failed.length && r.rule?.metric !== 'count' ? g.failed.length + ' 处偏差' : '',
    ]),
    col,
    ...position(ds, line, settings.offset),
    ...(c.trace && part && { source: acquiredPoint(c.trace, part.peak) }),
    csv: details ? csvBlob([partsCSV(r, { source: c, ds, settings, area })]) : undefined,
  }
}
export function evaluate(e: Engine, candidate: Plan, bytes: number, progress: Progress = () => {}) {
  return inspectItem(e, candidate, bytes, progress, {})
}
async function inspectItem(
  e: Engine,
  candidate: Plan,
  bytes: number,
  progress: Progress,
  pass: Pass,
  stage?: 'produce' | 'derived',
): Promise<Summary> {
  const ds = e.active
  const q = candidate.action
  if (pass.last?.kind !== q.kind) pass.last = undefined
  if (q.kind === 'register' && q.spec.reference === groupLabel(ds) && e.points) {
    const spec = checkedRegister(ds, q.spec)
    const ref = await measured(e.points, groupLabel(ds))
    check(ref.digest === spec.digest, '参考点云内容或点序已变化，请重新选取')
    return { status: 'skip', note: '参考点云自身' }
  }
  const peer = q.kind === 'surface' && q.spec.baseline === 'peer' ? q.spec.peer : undefined
  const own = peer && e.groups.filter(g => groupLabel(g) === peer.name)
  const reference = own?.length === 1 && own[0].id === ds.id
  const other =
    ds.otherId !== undefined && ds.other === candidate.input.preset && peer?.pass && reference
  // Opposite passes have different origins and direction. Validate the task
  // against the selected source before treating its named peer as a reference.
  const p =
    stage === 'derived'
      ? readNext(candidate, ds)
      : readPlan(JSON.stringify(candidate), other ? (await e.select({ id: ds.otherId! })).active : ds)
  const { action: a, scale } = p,
    settings = { ...ds.defaults, ...p.settings }
  const details = bytes > 0
  if (a.kind === 'register') {
    const r = await register(e, { spec: a.spec, scale }, progress, false)
    const { status, coverage, error } = registrationStatus(r)
    const { current: x, reference: y } = r
    return {
      status,
      metric: '双向最近点距离',
      unit: r.unit,
      max: Math.max(x.max, y.max),
      mean: (x.mean * x.count + y.mean * y.count) / (x.count + y.count),
      over: coverage !== undefined ? x.count - x.within! + y.count - y.within! : undefined,
      valid: x.count + y.count,
      total: x.count + x.omitted + y.count + y.omitted,
      note: combined([
        error,
        coverage !== undefined && '较低覆盖率 ' + Number(coverage.toFixed(3)) + '%',
        '当前最大 ' + Number(x.max.toPrecision(6)) + ' · 点 ' + x.worst.id,
        '参考最大 ' + Number(y.max.toPrecision(6)) + ' · 点 ' + y.worst.id,
      ]),
      csv: details ? registrationCSV(r) : undefined,
    }
  }
  if (a.kind === 'series') {
    const job = { settings, spec: a.spec, scale }
    const key = JSON.stringify([p.settings, scale, a.spec])
    if (pass.last?.kind !== 'series' || pass.last.key !== key) {
      pass.last = undefined
      const series = await sweep(e, job, (d, t) => progress(0.8 * d, t))
      pass.last = { kind: 'series', key, series }
    }
    const s = pass.last.series
    const g = grade(s, a.rule)
    const k = g.events[0] ?? g.gaps[0] ?? g.shorts[0]
    const hit = k === undefined ? undefined : interval(s, g, k)
    const i = hit?.worst
    const line = i === undefined ? undefined : s.spec.start + i
    const note = combined([
      g.fit && g.valid
        ? (g.fit.zone ? '直线度 ' : '残差峰谷 ') +
          Number((g.max - g.min).toPrecision(6)) +
          (g.field.unit ? ' ' + g.field.unit : '')
        : '',
      g.over && lineLabel(g.over, ' 行超限'),
      g.invalid && lineLabel(g.invalid, ' 行无法测量'),
      g.brief && lineLabel(g.brief, ' 行短段'),
    ])
    const canSave = details && g.count * 180 <= bytes
    return {
      status: g.over ? 'over' : g.invalid || g.brief ? 'review' : g.limited ? 'ok' : 'info',
      metric: g.field.name,
      unit: g.field.unit,
      min: g.min,
      max: g.max,
      mean: g.mean,
      valid: g.valid,
      total: g.count,
      over: g.over,
      note: note || lineLabel(g.valid),
      trend: trend(g),
      ...position(ds, line, a.spec.channel === 'height' ? settings.offset : undefined),
      ...(i === undefined ? {} : seriesLocation(s, i, g.field.id)),
      csv: canSave
        ? await seriesCSV(ds, job, s, g, (d, t) => progress(0.8 * t + 0.2 * d, t))
        : undefined,
      detailSkipped: !canSave,
    }
  }
  if (a.kind === 'laser') {
    const { spec } = a
    const r = await traceLaser(e, { settings, spec }, (n, t) => progress(0.8 * n, t))
    const { count } = laserLayout(ds, spec)
    const first = r.frames[r.worst]
    const b = frameBox(ds, first.frame, spec.roi)
    const csv = details ? laserCSV(ds, r) : undefined
    const npz =
      r.valid && (stage === 'produce' || (csv && csv.size <= bytes))
        ? await laserNPZ(ds, r, (n, t) => progress(0.8 * t + 0.2 * n, t))
        : undefined
    return {
      status: r.review ? 'review' : 'ok',
      metric: '光条有效率',
      unit: '%',
      mean: (r.valid * 100) / r.total,
      min: (r.frames.reduce((v, f) => Math.min(v, f.valid), count) * 100) / count,
      max: (r.frames.reduce((v, f) => Math.max(v, f.valid), 0) * 100) / count,
      valid: r.valid,
      total: r.total,
      col: Math.floor((b.left + b.right) / 2),
      ...position(ds, Math.floor((b.top + b.bottom) / 2)),
      note: combined([
        r.frames.length + ' 帧',
        r.review && r.review + ' 帧需复核',
        r.saturated && r.saturated + ' 点饱和',
        spec.calibration && '两平面标定' + (spec.extend ? ' · 允许外推' : ''),
      ]),
      csv,
      npz,
    }
  }
  if (a.kind === 'feature') {
    const job = { settings, scale, spec: a.spec }
    const f = await locateFeatures(e, job, progress)
    const hit = f.items.find(item => item.issue) ?? f.items[0]
    const line = hit?.line ?? Math.floor((a.spec.box.top + a.spec.box.bottom) / 2)
    const col = hit?.col ?? Math.floor((a.spec.box.left + a.spec.box.right) / 2)
    const value = a.spec.local ? (f.best === undefined ? undefined : 100 * f.best) : f.items.length
    return {
      status: f.status,
      metric: a.spec.local ? '最大相似度' : '部件数量',
      unit: displayLabel(p.unit),
      mean: value,
      min: value,
      max: value,
      valid: f.valid,
      total: f.total,
      col,
      ...position(ds, line, a.spec.channel === 'height' ? settings.offset : undefined),
      note: combined([
        f.title,
        f.items.length + ' 处',
        hit?.distance !== undefined && '偏移 ' + Number(hit.distance.toFixed(2)) + ' px',
        hit?.height !== undefined && '高差 ' + Number(hit.height.toFixed(4)) + ' ' + heightUnit(scale),
        f.incomplete && '数据不完整',
      ]),
      csv: details ? featureCSV(ds, job, f) : undefined,
    }
  }
  if (a.kind === 'surface') {
    if (reference) return { status: 'skip', note: '参考件自身' }
    const job = { settings, scale, spec: a.spec }
    const s = await inspectSurface(e, job, progress)
    const { rejected, incomplete, limited, uncertain } = surfaceStatus(s)
    const first = s.spots[0] ?? s.firstMissing
    return {
      status: rejected
        ? 'over'
        : incomplete
          ? 'review'
          : !limited
            ? s.count
              ? 'review'
              : 'info'
            : 'ok',
      metric: a.spec.model ? '模型分数' : a.spec.channel === 'image' ? '灰度偏差' : '高度偏差',
      score: s.seenTraining ? undefined : countsOf(s.overlap),
      seenTraining: s.seenTraining,
      maskIssue: s.maskIssue,
      unit: s.unit,
      min: s.min,
      max: s.max,
      mean: s.mean,
      valid: s.valid,
      total: s.total,
      over: limited && !uncertain ? s.count : undefined,
      col: first?.col,
      ...position(ds, first?.line, a.spec.channel === 'height' ? settings.offset : undefined),
      note: combined([
        s.count + (limited && !uncertain ? ' 处超限' : ' 处候选'),
        s.blocks &&
          s.blocks.step +
            ' × ' +
            s.blocks.step +
            ' 分块' +
            (s.match?.center ? ' · 已扣中位差 ' + Number(s.blocks.offset.toFixed(5)) : ' '),
        s.valid < s.total && s.total - s.valid + (s.blocks ? ' 块未比较' : ' px 未比较'),
        s.seenTraining && '训练图',
        !s.seenTraining && s.overlap && pixelSummary(s.overlap),
        s.maskIssue,
        s.match?.pass
          ? (uncertain ? '配准待复核' : '过车配准') + ' · 灰度相关 ' + (s.match.score?.toFixed(3) ?? '—')
          : s.match && '偏移 ' + s.match.dx + ' 列 ' + s.match.dy + ' 行',
      ]),
      csv: details ? surfaceCSV(ds, job, s) : undefined,
    }
  }
  if (a.kind === 'flatness') {
    const { box, rule } = a.spec
    const plane = await planeInBox(
      e,
      { box, settings, axes: spatialAxes(ds, settings, scale) },
      progress,
    )
    const result = planeReadings(plane, p.unit, false, rule)
    const { status, note } = result.assessment!,
      zone = plane.slab
    const contact = primaryContact(plane)
    const corners = [
      { line: box.top, col: box.left },
      { line: box.bottom - 1, col: box.right - 1 },
    ].map(({ line, col }) => ({
      line,
      col,
      channel: 'height' as const,
      raw: { x: col, y: line, z: 0 },
    }))
    return {
      status,
      note,
      metric: '最小区域宽度',
      unit: p.unit,
      mean: zone?.resolved ? zone.width : undefined,
      valid: plane.count,
      total: plane.total,
      ...position(ds, contact?.line, settings.offset),
      col: contact?.col,
      csv: details
        ? csvBlob([measurementCSV('plane', 'grid', result, corners, ds, settings, scale)])
        : undefined,
    }
  }
  if (a.kind === 'pattern') {
    const { channel, box, sampleBand, rule } = a.spec
    const r = await getRegion(e, { settings, channel, box, sampleBand, along: rule.along })
    const g = gradePattern(r, rule)
    const offset = channel === 'height' ? settings.offset : 0
    return {
      status: g.status,
      metric: '主峰数量',
      unit: '个',
      mean: g.peaks?.main.length,
      note: g.note,
      valid: r.valid,
      total: r.total,
      step: sampleBand ? 4 : 1,
      ...position(ds, g.where?.line, channel === 'height' ? offset : undefined),
      col: g.where?.col,
      csv: details
        ? csvBlob([regionCSV(r, g.peaks, ds, offset, undefined, settings, g, sampleBand, scale)])
        : undefined,
    }
  }
  if (a.kind === 'timing') {
    const r = await inspectTiming(
      e,
      {
        spec: a.spec,
        bytes: stage === 'produce' ? Math.max(1, bytes) : bytes,
        source: { settings, scale },
      },
      progress,
    )
    const defect = r.bad || r.missing
    const sample = r.sampled
    const reason = a.spec.sampling && typeof r.travel === 'string' ? r.travel : ''
    return {
      status: defect
        ? 'over'
        : r.idle || reason || sample?.missed || r.measured?.empty
          ? 'review'
          : 'ok',
      metric: '时序异常记录',
      unit: '行',
      mean: r.bad + r.missing,
      note: combined([
        r.bad + ' 条异常',
        r.missing && r.missing + ' 行缺记录',
        r.interval !== null && Number(r.interval.toPrecision(6)) + ' ' + r.axis,
        r.idle && '编码器恒为 0',
        r.pulses !== null && r.pulses + ' 脉冲/行',
        r.pitch !== null && Number(r.pitch.toPrecision(6)) + ' mm/行',
        reason,
        sample && '等距 ' + sample.rows + ' 行 · 重复 ' + sample.repeated + ' · 留空 ' + sample.missed,
        r.measured && '实测 ' + r.measured.points + ' 点 · ' + r.measured.empty + ' 空行',
      ]),
      ...position(ds, r.issues[0]?.start),
      csv: r.csv,
      npz: sample?.npz,
      ply: r.measured?.ply,
    }
  }
  if (a.kind === 'alignment') {
    const r = await alignChannels(e, { settings, spec: a.spec }, progress)
    const { outside, ok, verdict, limited } = alignmentStatus(r, settings.offset)
    const offsets = ok.map(s => s.offset),
      point = outside[0] ?? r.sections.find(s => s.issue)
    return {
      status: verdict === '需复核' ? 'review' : outside.length ? 'over' : limited ? 'ok' : 'info',
      metric: '高度偏移',
      unit: '行',
      min: ok.length ? Math.min(...offsets) : undefined,
      max: ok.length ? Math.max(...offsets) : undefined,
      mean: ok.length ? offsets.reduce((a, b) => a + b, 0) / ok.length : undefined,
      valid: ok.length,
      total: r.sections.length,
      over: limited ? outside.length : undefined,
      note: combined([
        r.estimate !== null && '中位数 ' + r.estimate + ' 行',
        ok.length + '/' + r.sections.length + ' 窗',
        r.reason,
        outside.length && outside.length + ' 窗超限',
      ]),
      ...position(ds, point?.start),
      col: point ? a.spec.box.left : undefined,
      csv: details ? alignmentCSV(ds, r, settings) : undefined,
    }
  }
  if (a.kind === 'inspection') {
    const r = await inspectScan(e, settings, a.criteria, progress),
      f = primaryFinding(r.findings)
    const count = r.findings.length + r.omitted
    return {
      status: count ? 'review' : 'ok',
      metric: '采集检查',
      unit: '段',
      mean: count,
      note: combined([count + ' 段提示', f && causes[f.kind], r.omitted && '另有未列明区间']),
      ...position(ds, f?.start, f?.channel === 'height' ? settings.offset : undefined),
      col: f?.band && centerColumn(f.band),
      csv: details ? csvBlob([inspectionCSV(ds, r)]) : undefined,
    }
  }
  return cloudSummary(e, p, settings, progress, details, pass)
}
const errorRow = (e: unknown): Summary => ({ status: 'error', note: message(e).slice(0, 300) })
function generatedFile(plan: Plan, row: Summary) {
  const file = row.npz ?? row.ply
  check(
    file,
    '首项未生成' +
      product(plan) +
      '，请检查' +
      (plan.action.kind === 'laser' ? '光条有效率' : '编码器记录'),
  )
  return new File(
    [file],
    row.ply ? 'measured.ply' : plan.action.kind === 'laser' ? 'laser.npz' : 'sampled.npz',
  )
}
export async function regenerate(engine: Engine, job: { args: Choice; plan: Plan }, progress: Progress) {
  check(product(job.plan), '此检测项不生成新数据')
  const row = await inspectItem(await engine.select(job.args), job.plan, 0, progress, {}, 'produce')
  return generatedFile(job.plan, row)
}
/** Reopen the same artifact that goes in the report, even when attachments
 * have been disabled or the detail budget has run out. */
async function consume(file: File) {
  const next = new Engine()
  const index = await next.index([{ file, path: file.name }])
  check(index.groups.length === 1, '无法读取首项生成的数据')
  await next.open({ id: 0 })
  return next
}
/** Run in a separate selection. Opening a different group never replaces the
 * current image or changes its raw layout, display settings, or calibration. */
export async function runGroup(
  engine: Engine,
  job: BatchJob,
  progress: Progress = () => {},
): Promise<BatchGroup> {
  const { target, suite } = job,
    { tasks } = suite
  check(tasks.length > 0 && tasks.length <= maxTasks, '请选择有效的组合方案')
  const linked = suite.schema === sequence
  checkOrder(tasks, linked)
  let reader: Engine
  try {
    reader = await engine.select(target.args)
  } catch (err) {
    return { ...target, items: tasks.map(() => errorRow(err)) }
  }
  const items: Summary[] = []
  let left = job.bytes
  let pictures = job.pictures
  let blocked: Summary | undefined
  const pass: Pass = {}
  for (const [i, t] of tasks.entries()) {
    const update = (n: number, total: number) =>
      progress(i + Math.min(1, n / Math.max(1, total)), tasks.length)
    update(0, 1)
    const produce = linked && i === 0
    let row: Summary
    try {
      row =
        blocked ??
        (await inspectItem(
          reader,
          t.plan,
          left,
          update,
          pass,
          produce ? 'produce' : t.from ? 'derived' : undefined,
        ))
    } catch (err) {
      pass.last = undefined
      row = errorRow(err)
    }
    if (pictures !== undefined && t.plan) {
      const photo = await reportImage(reader, t.plan.settings, row, pictures)
      if (photo) row.photo = photo
      if (typeof photo === 'object') pictures--
    }
    if (produce) {
      try {
        reader = await consume(generatedFile(t.plan, row))
      } catch (error) {
        blocked =
          row.status === 'error' ? errorRow(new Error('首项未完成，无法检测生成数据')) : errorRow(error)
      }
    }
    if (row.status !== 'error' && row.status !== 'skip') {
      if (!row.csv || row.csv.size > left) {
        delete row.csv
        row.detailSkipped = true
      } else left -= row.csv.size
      for (const key of ['npz', 'ply'] as const) {
        const data = row[key]
        if (!data) continue
        if (!row.csv || data.size > left) {
          delete row[key]
          row.detailSkipped = true
        } else left -= data.size
      }
    }
    items.push(row)
    update(1, 1)
  }
  return { ...target, items }
}

export { execute } from './suite.ts'

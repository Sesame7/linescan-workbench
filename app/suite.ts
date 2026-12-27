import { displayLabel } from './locale.ts'
import { check, groupLabel, version, type Dataset, type Methods } from './model.ts'
import { readPlan, documentOf, rawLayout, planText, mappedPlan, type Plan } from './plan.ts'
import { seriesTools } from './series.ts'
import { dimensions } from './part-rule.ts'
import { references } from './surface.ts'
import type { Progress } from './window.ts'
import { calibrationSchema } from './standard-file.ts'
import { checkedLayout } from './raw.ts'
import { object } from './source-layout.ts'

export const collection = 'linescan-workbench/suite-1'
export const sequence = 'linescan-workbench/suite-2'
const multi = (schema: unknown) => schema === collection || schema === sequence
export const maxTasks = 32
export const maxCases = 5000
const maxBytes = 512 * 1024
export const names = {
  register: '点云差异',
  laser: '激光线',
  feature: '部件定位',
  pattern: '周期判定',
  flatness: '平面度',
  timing: '采集时序',
  alignment: '通道对齐',
  series: '连续测量',
  inspection: '采集检查',
  processing: '点云处理',
  surface: '表面偏差',
}
export interface Item {
  name: string
  plan: Plan
  /** All checks following the first item use its NPZ or PLY output. */
  from?: 1
}
export interface Suite {
  schema: typeof collection | typeof sequence
  version: string
  name: string
  tasks: Item[]
}
export type Choice = Methods['open']['args']
export const toJSON = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
export const jsonFile = (v: unknown) => new Blob([toJSON(v)], { type: 'application/json' })
export const titleOf = (p: Plan) => {
  const a = p.action
  if (a.kind === 'series') return seriesTools[a.spec.tool]
  if (a.kind === 'surface') {
    const reference = references[a.spec.baseline]
    return a.spec.model ? reference : reference + '偏差'
  }
  if (a.kind === 'feature') return a.spec.local ? '指定部件' : '部件计数'
  if (a.kind === 'processing' && a.params.rule) {
    const { metric } = a.params.rule
    return metric === 'count' ? dimensions.count : '区域' + dimensions[metric]
  }
  return names[a.kind]
}
export function label(name: string) {
  check(
    typeof name === 'string' && name.trim() && name.length <= 64 && !/[\0-\x1f]/.test(name),
    '名称应为 1 到 64 个字符',
  )
  return name.trim()
}
export const suiteOf = (name: string, tasks: Item[]): Suite => ({
  schema: tasks.some(t => t.from != null) ? sequence : collection,
  version,
  name: label(name),
  tasks,
})
export function product(plan: Plan) {
  const a = plan.action
  if (a.kind === 'laser') return '高度图'
  if (a.kind === 'timing' && a.spec?.sampling)
    return a.spec.sampling.kind === 'ply' ? '实测点云' : '等距图'
}
/** Only the actual output knows its row count, valid range and intrinsics.
 * Check the wiring and expected source here. All task-specific fields are
 * validated by readPlan against that output before any measurement. */
function checkNext(first: Plan, p: Plan) {
  const a = p.action,
    origin = first.action
  check(product(first), '首项需生成高度图、等距图或实测点云')
  check(
    (a.kind === 'inspection' && object(a.criteria)) ||
      (a.kind === 'processing' && object(a.params)) ||
      (a.kind === 'series' && object(a.spec) && object(a.rule)) ||
      (a.kind === 'surface' && object(a.spec) && !a.spec.peer && a.spec.baseline !== 'peer') ||
      ((a.kind === 'feature' || a.kind === 'pattern' || a.kind === 'flatness') && object(a.spec)),
    '此检测项不能直接在生成数据上运行',
  )
  check(!p.input.raw && p.input.preset === '', '请使用生成数据上的检测方案')
  if (origin.kind === 'laser') {
    const { roi: b, vertical } = origin.spec
    check(
      p.input.cols === (vertical ? b.bottom - b.top : b.right - b.left) &&
        p.input.height &&
        !p.input.points,
      '后续方案与高度图不符',
    )
  } else if (origin.kind === 'timing') {
    const sampling = origin.spec.sampling!
    const box = sampling.box
    const cols = box ? box.right - box.left : first.input.cols
    check(
      sampling.kind === 'ply'
        ? p.input.points && a.kind === 'processing'
        : !p.input.points && p.input.cols === cols,
      '后续方案与行程换算结果不符',
    )
  }
}
export function checkOrder(tasks: Item[], linked: boolean) {
  check(!linked || tasks.length > 1, '请在生成数据后添加检测项')
  for (const [i, t] of tasks.entries()) {
    const next = linked && i > 0
    check(next ? t.from === 1 : t.from === undefined, '请将生成方案放在首项，后续检测统一使用生成数据')
    if (next) checkNext(tasks[0].plan, t.plan)
  }
}
export function readNext(plan: Plan, ds: Dataset) {
  const p = readPlan(JSON.stringify(plan), ds)
  for (const [key, value] of Object.entries(ds.cut?.scale ?? ds.pathScale ?? {})) {
    const factor = p.scale[key as keyof Plan['scale']]
    check(factor === undefined || factor === value, '后续方案标定与生成数据不符')
  }
  return p
}
export function uniqueName(tasks: Item[], name: string) {
  const first = name.trim().slice(0, 58) || '检测项'
  let n = 1,
    candidate = first
  while (tasks.some(t => t.name === candidate)) candidate = first + ' ' + ++n
  return candidate
}
function document(text: string) {
  check(text.length <= maxBytes, '组合方案过大')
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法解析检测方案 JSON')
  }
}
export function isSuite(text: string) {
  return multi(document(text)?.schema)
}
export function isCalibration(text: string) {
  return document(text)?.schema === calibrationSchema
}
export async function recipeText(file: File) {
  if (file.size <= 65536) return planText(file)
  check(file.size <= maxBytes, '组合方案不能超过 512 KiB')
  const text = await file.text()
  const schema = document(text)?.schema
  check(multi(schema) || schema === mappedPlan, '普通单项方案不能超过 64 KiB')
  return text
}
/** Use the saved zero policy only as a decode hint. unpack still verifies every input. */
export function coordinateMode(text: string) {
  const doc = document(text)
  const input = (multi(doc?.schema) ? doc?.tasks?.[0]?.plan : doc)?.input
  if (input?.coordinates === 'map' || input?.coordinates === 'map0')
    return input.coordinates as 'map' | 'map0'
}
export function firstLayout(text: string, size: number) {
  const doc = document(text)
  if (doc?.schema === calibrationSchema) {
    check(doc.input?.raw, '此标定文件没有 RAW 布局')
    return checkedLayout(size, doc.input.raw)
  }
  return rawLayout(multi(doc?.schema) ? JSON.stringify(doc?.tasks?.[0]?.plan ?? null) : text, size)
}
/** A suite holds plans with their own calibration. It
 * contains no paths and never determines which local files will be opened.
 * The CLI may unpack before reading a dataset, but the runner ALWAYS validates
 * every item against the actual input again before executing it. */
export function unpack(text: string, ds?: Dataset): Suite {
  const data = document(text)
  const validate = (t: string) => (ds ? readPlan(t, ds) : documentOf(t))
  if (!multi(data?.schema)) {
    const plan = validate(text)
    return suiteOf('检测方案', [
      { name: ds ? titleOf(plan) : names[plan.action.kind] || '检测项', plan },
    ])
  }
  check(
    Array.isArray(data.tasks) && data.tasks.length > 0 && data.tasks.length <= maxTasks,
    '组合方案需要 1 到 32 项检测',
  )
  const seen = new Set<string>()
  const tasks: Item[] = data.tasks.map((t: Item) => {
    const name = label(t?.name)
    check(!seen.has(name), '检测项名称不能重复')
    seen.add(name)
    const plan = (t.from === 1 ? documentOf : validate)(JSON.stringify(t.plan ?? null))
    return { name, plan, ...(t.from !== undefined && { from: t.from }) }
  })
  checkOrder(tasks, data.schema === sequence)
  const result = suiteOf(data.name, tasks)
  check(jsonFile(result).size <= maxBytes, '组合方案过大')
  return result
}
export interface Target {
  name: string
  displayName?: string
  args: Choice
}
export type Decision = 'ok' | 'over' | 'review' | 'info' | 'error' | 'skip'
export const statusText = {
  ok: '正常',
  over: '超限',
  review: '需复核',
  info: '未设限',
  error: '未完成',
  skip: '基准件',
}
export interface Summary {
  photo?: import('./report-images.ts').ReportImage | 'limit' | 'unavailable'
  source?: import('./provenance.ts').Acquisition
  score?: import('./scores.ts').PixelCounts
  maskIssue?: string
  seenTraining?: boolean
  status: Decision
  note: string
  metric?: string
  unit?: string
  min?: number
  max?: number
  mean?: number
  valid?: number
  total?: number
  over?: number
  line?: number
  col?: number
  edgeColumns?: [number, number]
  centerOnly?: boolean
  row?: number
  frame?: number
  step?: number
  trend?: Array<[number, number] | null>
  csv?: Blob
  npz?: Blob
  ply?: Blob
  detailSkipped?: boolean
}
export interface BatchGroup extends Target {
  items: Summary[]
}
export interface BatchJob {
  pictures?: number
  target: Target
  suite: Suite
  bytes: number
}
export const runSchema = 'linescan-workbench/run-1'
export interface Run {
  schema: typeof runSchema
  time: string
  version: string
  suite: Suite
  groups: BatchGroup[]
}
export function newRun(suite: Suite): Run {
  return { schema: runSchema, version, time: new Date().toISOString(), suite, groups: [] }
}
export const detailBudget = 128 * 1024 * 1024
export function decision(items: Summary[]): Decision {
  for (const key of ['over', 'error', 'review', 'info', 'ok'] as const)
    if (items.some(i => i.status === key)) return key
  return 'skip'
}
export function tally(run: Run) {
  const counts = { ok: 0, over: 0, review: 0, info: 0, error: 0, skip: 0 }
  for (const g of run.groups) counts[decision(g.items)]++
  return counts
}
export function mergeTasks(list: Item[], extra: Item[]) {
  const tasks = list.slice()
  for (const t of extra) {
    check(tasks.length < maxTasks, '同一组合最多 32 项检测')
    tasks.push({ ...t, name: uniqueName(tasks, t.name) })
  }
  checkOrder(
    tasks,
    tasks.some(t => t.from !== undefined),
  )
  return tasks
}
export type Runner = (job: BatchJob, progress: Progress) => Promise<BatchGroup>
// At most two 256 × 144 PNGs per result. A separate limit keeps attachments
// from displacing the CSV details in the archive.
export const pictureLimit = 48
export async function execute(
  suite: Suite,
  targets: Target[],
  run: Runner,
  onProgress: (i: number, n: number, total: number) => void,
  budget = detailBudget,
  attachPictures = false,
): Promise<Run> {
  const result = newRun(suite)
  let pictures = pictureLimit
  check(!!targets.length, '请至少选择一组数据')
  check(targets.length * suite.tasks.length <= maxCases, '单批检测项超过 5000，请分批运行')
  for (const [i, target] of targets.entries()) {
    onProgress(i, 0, 1)
    const g = await run({ target, suite, bytes: budget, ...(attachPictures && { pictures }) }, (n, t) =>
      onProgress(i, n, t),
    )
    result.groups.push(g)
    for (const item of g.items) {
      if (typeof item.photo === 'object') pictures--
      budget -= (item.csv?.size ?? 0) + (item.npz?.size ?? 0) + (item.ply?.size ?? 0)
    }
    onProgress(i, 1, 1)
  }
  return result
}
export type Scope = 'current' | 'all' | 'frames' | 'selection'
export function targetsFor(
  ds: Dataset,
  index: import('./model.ts').Index,
  args: Choice,
  scope: Scope,
  selected: Set<number>,
) {
  const target = (group: import('./model.ts').Group, opts: Choice) => {
    const { solo } = opts
    const frame = '· 帧'
    const name = groupLabel(group) + (solo != null ? ' ' + frame + ' ' + solo : '')
    const shown =
      (group.displayName ?? groupLabel(group)) +
      (solo != null ? ' ' + displayLabel(frame) + ' ' + solo : '')
    return { name, ...(shown !== name && { displayName: shown }), args: opts }
  }
  if (scope === 'current') return [target(ds, args)]
  if (scope === 'frames') {
    check(ds.frames > 1 && !ds.streamLines, '当前数据不能按帧运行')
    check(ds.last - ds.first + 1 <= maxCases, '单批最多 5000 帧')
    return Array.from({ length: ds.last - ds.first + 1 }, (_, k) =>
      target(ds, { ...args, solo: ds.first + k }),
    )
  }
  return index.groups
    .filter(g => scope === 'all' || selected.has(g.id))
    .map(g =>
      target(g, {
        id: g.id,
        raw: g.rawBytes ? args.raw : undefined,
        interpret: args.interpret,
        mode: args.mode,
        full: args.full,
      }),
    )
}

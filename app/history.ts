import { check } from './model.ts'
import { displayLabel, wireUnit } from './locale.ts'
import { row, csvBlob } from './csv.ts'
import { windowAction } from './plan.ts'
import { maxCases, runSchema, statusText, type Run, type Summary, type Suite } from './suite.ts'

export const historyText = (run: Run) =>
  JSON.stringify(run, (key, v) =>
    key === 'csv' || key === 'npz' || key === 'ply' || key === 'photo'
      ? undefined
      : key === 'unit' && typeof v === 'string'
        ? wireUnit(v)
        : v,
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
export type Sample = Pick<Summary, 'status' | 'mean' | 'unit' | 'valid' | 'total'>
export interface Snapshot {
  time: string
  /** A single-group pair is comparable even if source names differ. */
  singleSource?: string
  groups: (Sample[] | null)[]
}
export interface Comparison extends Snapshot {
  earlier?: Snapshot[]
}
export const historyLimit = 64 * 1024 * 1024
/** The manifest contains no source blobs. Never execute its plans. A history
 * match requires the same checks and a unique name on both sides. */
export function readHistory(run: Run, text: string): Comparison {
  check(text.length <= historyLimit, '历史记录过大')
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
      data.groups.length * run.suite.tasks.length <= maxCases &&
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
      typeof g?.name === 'string' &&
        g.name.length <= 4096 &&
        Array.isArray(g.items) &&
        g.items.length === run.suite.tasks.length,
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
    return data.groups[id].items.map((r, j) => {
      check(typeof r?.status === 'string' && Object.hasOwn(statusText, r.status), issue)
      const current = g.items[j]
      check(r.unit === undefined || (typeof r.unit === 'string' && r.unit.length <= 96), issue)
      if (current.unit !== undefined && (r.unit !== undefined || Number.isFinite(r.mean)))
        check(wireUnit(current.unit) === wireUnit(r.unit ?? ''), '历史记录中的计量单位不同')
      return {
        status: r.status,
        unit: r.unit === undefined ? undefined : wireUnit(r.unit),
        valid: Number.isFinite(r.valid) ? r.valid : undefined,
        total: Number.isFinite(r.total) ? r.total : undefined,
        mean: typeof r.mean === 'number' && Number.isFinite(r.mean) ? r.mean : undefined,
      }
    })
  })
  check(groups.some(Boolean), '未找到可唯一对应的历史数据组')
  const singleSource =
    run.groups.length === 1 && data.groups.length === 1 && run.groups[0].name !== data.groups[0].name
      ? data.groups[0].name
      : undefined
  return { time: new Date(data.time).toISOString(), groups, singleSource }
}

/** Load serially and retain only matched scalars. Full histories contain plans
 * and plots which can be large, and must not become part of the next run. */
export async function loadHistory<T>(
  run: Run,
  files: readonly T[],
  read: (file: T, limit: number) => Promise<string>,
): Promise<Comparison> {
  check(files.length >= 1 && files.length <= 32, '一次可对照 1–32 份历史记录')
  const entries: Snapshot[] = []
  const times = new Set<number>()
  let bytes = 0
  for (const file of files) {
    const text = await read(file, historyLimit)
    bytes += new Blob([text]).size
    check(bytes <= 2 * historyLimit, '历史记录合计不能超过 128 MiB')
    const entry = readHistory(run, text)
    const time = Date.parse(entry.time)
    if (files.length > 1) {
      check(time < Date.parse(run.time), '多次对照只能使用早于本次的记录')
      check(!times.has(time), '历史记录时间重复')
    }
    times.add(time)
    entries.push(entry)
  }
  entries.sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  if (entries.length > 1)
    run.groups.forEach((g, i) =>
      g.items.forEach((_, j) => {
        const units = new Set(
          entries
            .map(d => d.groups[i]?.[j])
            .filter(s => usable(s) !== undefined)
            .map(s => s?.unit ?? ''),
        )
        check(units.size <= 1, '历史记录中的计量单位不同')
      }),
    )
  const latest = entries.pop()!
  return entries.length ? { ...latest, earlier: entries } : latest
}

export const snapshots = (old: Comparison) => [...(old.earlier ?? []), old] as Snapshot[]
export const differentNames = (old?: Comparison) =>
  !!old && snapshots(old).some(s => s.singleSource !== undefined)
export function usable(sample?: Sample) {
  return sample &&
    (sample.status === 'ok' || sample.status === 'over' || sample.status === 'info') &&
    Number.isFinite(sample.mean)
    ? sample.mean
    : undefined
}

/** Each usable past run has one vote. The current result is a holdout.
 * A change in run length does not multiply the weight of that run. */
export function historical(old: Comparison | undefined, i: number, j: number, current: Sample) {
  if (!old?.earlier) return
  const series = snapshots(old).map(s => usable(s.groups[i]?.[j]))
  const result = usable(current)
  const values = series.filter((v): v is number => v !== undefined)
  const n = values.length
  const min = n ? Math.min(...values) : undefined
  const max = n ? Math.max(...values) : undefined
  const range = n >= 2 && min !== undefined && max !== undefined ? max - min : undefined
  let center = 0,
    squares = 0
  for (const [k, v] of values.entries()) {
    const d = v - center
    center += d / (k + 1)
    squares += d * (v - center)
  }
  const mean = n && Number.isFinite(center) ? center : undefined
  const sd = n >= 2 ? Math.sqrt(squares / (n - 1)) : undefined
  const delta = mean !== undefined && result !== undefined ? result - mean : undefined
  const unit =
    current.unit ??
    displayLabel(snapshots(old).find(s => s.groups[i]?.[j]?.unit)?.groups[i]?.[j].unit ?? '')
  return {
    series: [...series, result],
    n,
    min,
    max,
    mean,
    unit,
    range: Number.isFinite(range) ? range : undefined,
    sd: Number.isFinite(sd) ? sd : undefined,
    delta: Number.isFinite(delta) ? delta : undefined,
  }
}
export type HistoryStats = NonNullable<ReturnType<typeof historical>>

export function historyCSV(run: Run, old: Comparison) {
  const lines = [
    row([
      'time_utc',
      'record',
      'group_index',
      'group',
      'source_group',
      'task_index',
      'task',
      'kind',
      'unit',
      'status',
      'mean',
      'valid',
      'total',
      'in_baseline',
      'excluded_reason',
    ]),
  ]
  const history = snapshots(old)
  run.groups.forEach((g, i) =>
    g.items.forEach((current, j) => {
      const task = run.suite.tasks[j]
      const add = (time: string, sample: Sample | undefined, now: boolean, source?: string) => {
        const reason = !sample
          ? 'unmatched'
          : sample.status === 'review' || sample.status === 'error' || sample.status === 'skip'
            ? sample.status
            : !Number.isFinite(sample.mean)
              ? 'no_value'
              : now
                ? 'current'
                : ''
        lines.push(
          row([
            time,
            now ? 'current' : 'history',
            i + 1,
            g.name,
            sample ? (source ?? g.name) : '',
            j + 1,
            task.name,
            task.plan.action.kind,
            displayLabel(sample?.unit ?? ''),
            sample?.status,
            sample?.mean,
            sample?.valid,
            sample?.total,
            reason ? 0 : 1,
            reason,
          ]),
        )
      }
      for (const s of history) add(s.time, s.groups[i]?.[j], false, s.singleSource)
      add(run.time, current, true)
    }),
  )
  return csvBlob(lines)
}

import { check } from './model.ts'
import { checkedPartRule, type PartRule } from './part-rule.ts'
import type { Axes } from './scale.ts'
import type { Part } from './footprint.ts'
import { Neighborhood } from './neighbors.ts'
import { referencePlane, level, type Datum } from './datum.ts'
import { partition, type Direction, type Link, type ScanGrid, type Split } from './partition.ts'
export interface Parameters {
  rule?: PartRule
  fixed?: import('./geometry.ts').Plane
  neighbors: number
  search: number | null
  tolerance: number | null
  anchors: number[]
  direction: Direction
  offset: number | null
  link: Link
  radius: number | null
  minimum: number | null
}
export const defaults = (ordered: boolean, paired = false): Parameters => ({
  neighbors: ordered && !paired ? 2 : 3,
  search: null,
  tolerance: null,
  anchors: [],
  direction: 'both',
  offset: null,
  link: paired ? 'space' : ordered ? 'grid' : 'projection',
  radius: null,
  minimum: null,
})
export interface Job {
  xyz: Float64Array
  grid?: ScanGrid
  axes: Axes
  params: Parameters
  /** Local remeasurement must retain the original coordinate frame, even if
   * the local dominant surface is the top of a raised feature. */
  datum?: Datum
}
export interface Processed {
  rule?: PartRule
  /** Full array in leveled coordinates, or calibrated XYZ if no datum. Indices match input. */
  xyz: Float64Array
  labels: Int32Array
  parts: Part[]
  axes: Axes
  datum?: Datum
  spacing: number
  settings: Split & { search: number; neighbors: number; tolerance: number }
  removed: number
  /** Components smaller than minimum, and additional ones beyond the safety limit. */
  suppressed: number
  omitted: number
  candidate: number
}
function validate({ xyz, grid, axes, params: q }: Job) {
  const n = xyz.length / 3
  check(Number.isInteger(n) && n >= 3, '处理至少需要三个点')
  check(!grid || grid.origin.length === n * 2, '扫描坐标与点数不符')
  check(
    [axes.x, axes.y, axes.z].every(v => v > 0 && Number.isFinite(v)),
    '坐标比例无效',
  )
  checkParameters(q)
}
export function checkParameters(q: Parameters) {
  if (q.rule !== undefined) checkedPartRule(q.rule, q.direction === 'objects')
  check(
    ['both', 'positive', 'negative', 'objects'].includes(q.direction) &&
      ['space', 'projection', 'grid'].includes(q.link),
    '不支持的区域提取方式',
  )
  if (q.fixed) {
    const { center: c, normal: n } = q.fixed
    check(
      !q.anchors.length &&
        [c.x, c.y, c.z, n.x, n.y, n.z].every(Number.isFinite) &&
        Math.abs(Math.hypot(n.x, n.y, n.z) - 1) < 1e-9,
      '固定基准面无效',
    )
  }
  check(
    [q.search, q.tolerance, q.radius].every(
      v => v === null || (Number.isFinite(v) && v > 0 && Number.isFinite(v * v)),
    ),
    '距离和容差应大于零',
  )
  check(q.offset === null || (q.offset >= 0 && Number.isFinite(q.offset)), '高度阈值不能为负')
  check(
    Number.isInteger(q.neighbors) && q.neighbors >= 0 && q.neighbors <= 100,
    '邻点数应为 0 到 100 的整数',
  )
  check(
    q.minimum === null || (Number.isInteger(q.minimum) && q.minimum > 0 && q.minimum <= 6_000_000),
    '最少点数应为正整数，最大 600 万',
  )
  check(q.anchors.length === new Set(q.anchors).size, '基准点重复')
}
/** This pipeline only consumes a snapshot of the current sampling, never the input file.
 * The worker owns its structured clone. Unit tests and callers retaining inputs get a copy. */
export async function processPoints(
  job: Job,
  progress?: (done: number, total: number) => void,
  owned = false,
): Promise<Processed> {
  validate(job)
  const { grid, axes, params: q } = job
  const p = owned ? job.xyz : job.xyz.slice(),
    n = p.length / 3
  let time = performance.now(),
    sent = 0
  progress?.(0, 100)
  const step = async (percent: number, force = false) => {
    if (!progress || (!force && performance.now() - time < 32)) return
    await new Promise<void>(done => setTimeout(done, 0))
    sent = Math.max(sent, Math.floor(percent))
    progress(sent, 100)
    time = performance.now()
  }
  let span = 0
  for (let i = 0; i < p.length; i += 3) {
    p[i] *= axes.x
    p[i + 1] *= axes.y
    p[i + 2] *= axes.z
    span = Math.max(span, Math.abs(p[i] - p[0]), Math.abs(p[i + 1] - p[1]), Math.abs(p[i + 2] - p[2]))
  }
  check(span > 0 && Number.isFinite(span * span) && span * span > 0, '点位重合或坐标超出计算范围')
  const labels = new Int32Array(n)
  const good = new Uint32Array(n)
  let count = 0
  const index = await Neighborhood.build(p, 3, t => step(1 + t * 18))
  const spacing = index.spacing()
  // Conservative default on a uniform scan. The manual radius is in the same unit as XYZ.
  const neighbors = n < 8 && q.search == null ? 0 : q.neighbors
  const search = q.search ?? spacing * 2
  await step(20, true)
  for (let i = 0; i < n; i++) {
    if (!neighbors || index.supported(i, search, neighbors)) good[count++] = i
    else labels[i] = -1
    if ((i & 8191) === 8191) await step(20 + (27 * i) / n)
  }
  check(count, '没有保留点，请增大去噪半径或降低邻点数')
  const keep = good.subarray(0, count)
  const tolerance = q.tolerance ?? spacing * 0.24
  const objects = q.direction === 'objects'
  if (!objects && q.anchors.some(i => labels[i] < 0))
    throw new Error('去噪会剔除已选基准点，请调整参数或重选基准。')
  await step(48, true)
  const datum = objects
    ? undefined
    : (job.datum ??
      (await referencePlane(p, keep, tolerance, q.anchors, t => step(48 + t * 13), q.fixed)))
  if (datum) level(p, datum)
  await step(62, true)
  const settings = {
    search,
    neighbors,
    tolerance,
    direction: q.direction,
    link: objects ? ('space' as const) : !grid && q.link === 'grid' ? ('projection' as const) : q.link,
    offset: objects ? 0 : (q.offset ?? Math.max(tolerance * 1.8, (datum?.rms ?? 0) * 4, spacing * 0.6)),
    radius: q.radius ?? spacing * 1.8,
    minimum:
      q.minimum ?? Math.max(3, Math.min(20, Math.ceil(count * 0.001)), Math.floor(count * 0.00025)),
  }
  const found =
    objects || datum
      ? await partition(p, labels, settings, grid, t => step(62 + t * 37))
      : { parts: [], suppressed: 0, omitted: 0, candidate: 0 }
  await step(100, true)
  return {
    xyz: p,
    labels,
    axes,
    spacing,
    settings,
    datum,
    ...(q.rule ? { rule: q.rule } : {}),
    removed: n - count,
    ...found,
  }
}

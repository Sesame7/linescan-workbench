import { check, inputPoint } from './model.ts'
import type { Engine } from './data.ts'
import { pace, type Progress } from './window.ts'
import { Neighborhood, type YieldWork } from './neighbors.ts'
import { registerICP, subset, type Solution } from './icp.ts'
import { inverse, mapped, fitRigid, unchanged, type Vec, type Rigid } from './rigid.ts'
import { checkedScale, type Scale } from './scale.ts'
import {
  readPair,
  checkedRegister,
  previewLimit,
  anchorIndices,
  rawPoint,
  type RegisterSpec,
  type Measured,
  type Side,
} from './point-pair.ts'

export interface RegisterJob {
  spec: RegisterSpec
  scale: Scale
}
export interface PointLink {
  id: number
  match: number
  original: Vec
  aligned: Vec
  neighbor: Vec
  distance: number
}
export interface DifferenceMap {
  xyz: Float64Array
  neighbor: Float64Array
  ids: Float64Array
  matches: Float64Array
  distance: Float64Array
}
export interface Distribution {
  count: number
  omitted: number
  rms: number
  mean: number
  median: number
  p95: number
  max: number
  worst: PointLink
  within?: number
  view?: DifferenceMap
}
export interface Registration {
  spec: RegisterSpec
  unit: string
  scale: number
  source: string
  sourceDigest: string
  solution: Solution
  controls: PointLink[]
  current: Distribution
  reference: Distribution
}
export const distanceUnit = (s: Scale) => (s.xyz ? 'mm' : '原始单位')
export async function pairFor(e: Engine, job: RegisterJob) {
  const spec = checkedRegister(e.active, job.spec)
  const scale = checkedScale(job.scale)
  const { a, b } = await readPair(e, spec.reference)
  check(b.digest === spec.digest, '参考点云内容或点序已变化，请重新选取')
  if (spec.sourceDigest) check(a.digest === spec.sourceDigest, '当前点云已变化，请重新选取对应点')
  return { spec, scale, a, b }
}
function link(
  a: Measured,
  b: Measured,
  i: number,
  j: number,
  t: Rigid,
  reverse: boolean,
  scale: number,
): PointLink {
  const original = rawPoint(a, i)
  const aligned = reverse ? original : mapped(t, original)
  const neighbor = reverse ? mapped(t, b.xyz, 3 * j) : rawPoint(b, j)
  const distance =
    scale * Math.hypot(aligned[0] - neighbor[0], aligned[1] - neighbor[1], aligned[2] - neighbor[2])
  return { original, aligned, neighbor, distance, id: inputPoint(a, i), match: inputPoint(b, j) }
}
function sampleMap(n: number): DifferenceMap {
  return {
    xyz: new Float64Array(3 * n),
    neighbor: new Float64Array(3 * n),
    distance: new Float64Array(n),
    ids: new Float64Array(n),
    matches: new Float64Array(n),
  }
}
function store(view: DifferenceMap, k: number, p: PointLink) {
  view.xyz.set(p.aligned, 3 * k)
  view.neighbor.set(p.neighbor, 3 * k)
  view.ids[k] = p.id
  view.matches[k] = p.match
  view.distance[k] = p.distance
}

type Visit = (i: number, match: number, distance: number) => void
export async function visitDistances(
  a: Measured,
  t: Rigid,
  tree: Neighborhood,
  scale: number,
  yieldWork: YieldWork,
  visit: Visit,
) {
  const tmp: Vec = [0, 0, 0]
  const n = a.xyz.length / 3
  for (let i = 0; i < n; i++) {
    if ((i & 4095) === 0) await yieldWork(i / n)
    mapped(t, a.xyz, 3 * i, tmp)
    const j = tree.closest(tmp[0], tmp[1], tmp[2])
    const d = Math.sqrt(tree.squared) * scale
    check(j >= 0 && Number.isFinite(d), '最近点距离超出计算范围')
    visit(i, j, d)
  }
}

/** Registration may use a subset. These statistics always visit all original
 * measured points in the opened ranges, once in each direction. */
async function distances(
  a: Measured,
  b: Measured,
  tree: Neighborhood,
  t: Rigid,
  side: Side,
  scale: number,
  tolerance: number | null,
  preview: boolean,
  tick: YieldWork,
): Promise<Distribution> {
  const count = a.xyz.length / 3,
    reverse = side === 'reference'
  const sorted = new Float64Array(count)
  const display = preview ? subset(count, previewLimit) : undefined
  const view = display ? sampleMap(display.length) : undefined
  let mean = 0,
    squares = 0,
    max = -1,
    worstIndex = 0,
    worstNeighbor = 0,
    within = 0,
    k = 0
  await visitDistances(a, reverse ? inverse(t) : t, tree, scale, tick, (i, j, d) => {
    sorted[i] = d
    mean += (d - mean) / (i + 1)
    squares += d * d
    if (d > max) {
      max = d
      worstIndex = i
      worstNeighbor = j
    }
    if (tolerance !== null && d <= tolerance) within++
    if (display && view && display[k] === i)
      store(view, k++, { ...link(a, b, i, j, t, reverse, scale), distance: d })
  })
  check(Number.isFinite(squares), '距离统计超出计算范围')
  const worst = link(a, b, worstIndex, worstNeighbor, t, reverse, scale)
  worst.distance = max
  if (view && view.ids.indexOf(worst.id) < 0) store(view, k - 1, worst)
  sorted.sort()
  const percentile = (p: number) => sorted[Math.ceil(count * p) - 1]
  const median = count % 2 ? percentile(0.5) : (sorted[count / 2 - 1] + sorted[count / 2]) / 2
  return {
    count,
    omitted: a.omitted,
    mean,
    rms: Math.sqrt(squares / count),
    median,
    p95: percentile(0.95),
    max,
    worst,
    within: tolerance === null ? undefined : within,
    view,
  }
}
export function registrationStatus(r: Registration) {
  const { spec: q, current: a, reference: b, solution: s } = r
  const error = s.ambiguous
    ? '存在相近的配准方向'
    : s.stalled
      ? '迭代未收敛'
      : a.omitted || b.omitted
        ? '含未参与比较的点'
        : ''
  const limited = q.tolerance !== null
  const coverage = limited ? Math.min(a.within! / a.count, b.within! / b.count) * 100 : undefined
  const below = (n: Distribution) =>
    n.within! * 100 < q.minCoverage * n.count - Number.EPSILON * 256 * n.count
  const status = error ? 'review' : !limited ? 'info' : below(a) || below(b) ? 'over' : 'ok'
  return { status, coverage, error } as const
}

export async function register(
  e: Engine,
  job: RegisterJob,
  progress?: Progress,
  preview = true,
): Promise<Registration> {
  const tick = pace(progress)
  const { spec, scale, a, b } = await pairFor(e, job)
  const factor = scale.xyz ?? 1
  await tick(0.04, true)
  const target = await Neighborhood.build(b.xyz, 3, n => tick(0.04 + 0.12 * n), undefined, true)
  let solution: Solution = { transform: unchanged(), iterations: 0 }
  const ids = spec.anchors ? [anchorIndices(a, spec, 0), anchorIndices(b, spec, 1)] : undefined
  if (ids) {
    const positions = (p: Measured, indices: number[]) =>
      Float64Array.from(indices.flatMap(i => rawPoint(p, i)))
    solution.transform = fitRigid(positions(a, ids[0]), positions(b, ids[1]))
  }
  if (spec.keep !== undefined)
    solution = await registerICP(
      a.xyz,
      b.xyz,
      target,
      spec.keep,
      n => tick(0.16 + 0.25 * n),
      ids ? solution.transform : undefined,
    )
  const t = solution.transform
  const controls = ids ? ids[0].map((i, k) => link(a, b, i, ids[1][k], t, false, factor)) : []
  const current = await distances(a, b, target, t, 'current', factor, spec.tolerance, preview, n =>
    tick(0.41 + 0.23 * n),
  )
  await tick(0.64, true)
  const source = await Neighborhood.build(a.xyz, 3, n => tick(0.64 + 0.12 * n), undefined, true)
  const reference = await distances(b, a, source, t, 'reference', factor, spec.tolerance, preview, n =>
    tick(0.76 + 0.23 * n),
  )
  await tick(1, true)
  return {
    spec,
    unit: distanceUnit(scale),
    scale: factor,
    solution,
    source: a.name,
    sourceDigest: a.digest,
    controls,
    current,
    reference,
  }
}

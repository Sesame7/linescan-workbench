import { axisX, channelAt, validAt } from './raster.ts'
import type { Engine } from './data.ts'
import {
  check,
  lineCount,
  sourceAt,
  rowsForFrame,
  rangeOK,
  MAX_POINTS,
  measuredZ,
  localPoint,
} from './model.ts'
import { processPoints } from './processing.ts'
import { maxCells, type Refinement, type RefineJob } from './refinement.ts'

/** Match by common ORIGINAL samples, never by rank or proximity of bounding boxes. */
export function matchComponent(
  job: RefineJob,
  rawSites: Uint32Array,
  labels: Int32Array,
  parts: number,
) {
  const votes = new Uint32Array(parts + 1),
    other = new Uint32Array(parts + 1)
  let sampled = 0
  for (let j = 0; j < rawSites.length && sampled < job.sites.length; j++) {
    const site = rawSites[j]
    while (sampled < job.sites.length && job.sites[sampled] < site) sampled++
    if (job.sites[sampled] !== site || labels[j] <= 0) continue
    if (job.labels[sampled] === job.target) votes[labels[j]]++
    else other[labels[j]]++
    sampled++
  }
  let id = 0,
    components = 0
  for (let k = 1; k <= parts; k++)
    if (votes[k]) {
      components++
      if (votes[k] > votes[id]) id = k
    }
  check(id && votes[id] * 2 > job.count, '原始点未能匹配到唯一主区域，请缩小选区或调整连接半径')
  return { id, matched: votes[id], foreign: other[id], fragments: components - 1 }
}

/** Read every valid source point at step 1. Refuse an over-budget job instead
 * of silently resampling or reporting a partial scan as full resolution. */
export async function refine(
  engine: Engine,
  job: RefineJob,
  progress?: (done: number, total: number) => void,
): Promise<Refinement> {
  const { area, settings, params, axes, datum } = job,
    ds = engine.active
  check(params.direction === 'objects' || datum, '缺少原分区的基准面')
  check(
    area
      ? !engine.points &&
          area.left >= 0 &&
          area.right <= ds.cols &&
          area.top >= 0 &&
          area.bottom <= lineCount(ds) &&
          area.right > area.left &&
          area.bottom > area.top
      : !!engine.points,
    '复测范围无效',
  )
  const size = area ? (area.right - area.left) * (area.bottom - area.top) : engine.points!.xyz.length / 3
  check(size > 0 && size <= maxCells, '请缩小复测范围')
  const capacity = Math.min(MAX_POINTS, size)
  const p = new Float64Array(capacity * 3),
    sites = new Uint32Array(capacity)
  const origin = area ? new Uint32Array(capacity * 2) : undefined
  let count = 0,
    missingLines = 0,
    tick = performance.now()
  const update = async (n: number) => {
    if (performance.now() - tick < 35) return
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    progress?.(Math.floor((20 * n) / size), 100)
    tick = performance.now()
  }
  progress?.(0, 100)
  if (area) {
    const { left, right, top, bottom } = area
    let line = top
    while (line < bottom) {
      const { frame, row } = sourceAt(ds, line, settings.offset)
      const end = Math.min(bottom, line + rowsForFrame(ds, frame) - row)
      const raster = await engine.layer(frame, 'height')
      const x = ds.paired ? await engine.layer(frame, 'x') : undefined
      if (!raster || (ds.paired && !x)) {
        missingLines += end - line
        line = end
        await update((line - top) * (right - left))
        continue
      }
      for (let y = row; line < end; line++, y++) {
        for (let col = left; col < right; col++) {
          const k = y * ds.cols + col
          if (!validAt(raster, x, k, settings, ds)) continue
          check(count < capacity, '复测有效点超过 600 万，请框选较小区域后处理')
          p[count * 3] = x ? channelAt(x, k) : (axisX(raster, k, col) ?? col * settings.step)
          p[count * 3 + 1] = raster.worldY?.[k] ?? line * settings.pitch
          p[count * 3 + 2] = channelAt(raster, k)
          origin![2 * count] = col
          origin![2 * count + 1] = line
          sites[count++] = (line - top) * (right - left) + col - left
        }
        if ((line & 15) === 15) await update((line - top + 1) * (right - left))
      }
    }
  } else {
    const xyz = engine.points!.xyz
    for (let i = 0; i < size; i++) {
      if ((i & 65535) === 0) await update(i)
      const z = measuredZ(engine.points!, i)
      if (!rangeOK(z, settings)) continue
      check(count < capacity, '复测有效点超过 600 万')
      p[count * 3] = xyz[i * 3]
      p[count * 3 + 1] = xyz[i * 3 + 1]
      p[count * 3 + 2] = z
      sites[count++] = engine.points!.sourceIds?.[i] ?? i
    }
  }
  const grid = area && origin ? { area, step: 1, origin: origin.subarray(0, 2 * count) } : undefined
  const result = await processPoints(
    { xyz: p.subarray(0, count * 3), axes, grid, params, datum },
    n => progress?.(20 + Math.floor(n * 0.78), 100),
    true,
  )
  const { id, matched, foreign, fragments } = matchComponent(
    job,
    sites.subarray(0, count),
    result.labels,
    result.parts.length,
  )
  const part = { ...result.parts[id - 1], id: job.target }
  const index = sites[part.peak]
  let peak: Refinement['peak'], mask: Uint32Array | undefined
  if (area && origin) {
    mask = new Uint32Array(Math.ceil(size / 32))
    for (let i = 0; i < count; i++)
      if (result.labels[i] === id) mask[sites[i] >> 5] |= 1 << (sites[i] & 31)
    const col = origin[2 * part.peak],
      line = origin[2 * part.peak + 1]
    const { frame, row } = sourceAt(ds, line, settings.offset)
    const r = await engine.layer(frame, 'height'),
      x = ds.paired ? await engine.layer(frame, 'x') : undefined
    const k = row * ds.cols + col
    check(r && validAt(r, x, k, settings, ds), '复测时原始极值点发生变化')
    peak = {
      col,
      line,
      x: x ? channelAt(x, k) : (axisX(r, k, col) ?? col * settings.step),
      y: r.worldY?.[k] ?? line * settings.pitch,
      z: channelAt(r, k),
    }
  } else {
    const xyz = engine.points!.xyz
    const id = (engine.points!.pointOffset ?? 0) + index
    const local = localPoint(engine.points!, id)
    peak = {
      index: id,
      x: xyz[local * 3],
      y: xyz[local * 3 + 1],
      z: measuredZ(engine.points!, local),
    }
  }
  const { candidate, suppressed, omitted, removed, spacing } = result
  progress?.(100, 100)
  return {
    part,
    matched,
    foreign,
    fragments,
    area,
    mask,
    peak,
    input: count,
    missingLines,
    candidate,
    suppressed,
    omitted,
    removed,
    spacing,
    settings: result.settings,
  }
}

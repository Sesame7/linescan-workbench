import type { Engine } from './data.ts'
import { check, sourceAt, type Raster } from './model.ts'
import { axisX, channelAt, validAt } from './raster.ts'
import { pace, type Progress } from './window.ts'
import type { ExtractJob } from './extract.ts'
import { displacement, scanScale, type Travel } from './motion.ts'
import { checkedSettings } from './scale.ts'
import { ScanPLY, vertexLimit } from './scan-vertices.ts'

export interface ScanResult {
  rows: number
  empty: number
  points: number
  total: number
  ply?: Blob
}

export async function encoderCloud(
  engine: Engine,
  job: ExtractJob,
  track: Travel,
  unit: number,
  pulses: Float64Array,
  write: boolean,
  progress?: Progress,
): Promise<ScanResult> {
  const ds = engine.active
  const { left, right, top, bottom } = job.box
  const { x, z } = scanScale(ds, job.scale)
  const settings = { ...job.settings, ...checkedSettings(job.settings, ds) }
  const basis = {
    first: ds.streamLines ? 1 : ds.first,
    rows: ds.streamLines ?? ds.rows,
    lag: settings.offset,
    sign: track.sign,
    origin: pulses[0],
    unit,
  }
  const rows = bottom - top,
    total = (right - left) * rows
  check(total <= 64_000_000, '扫描范围超过 6400 万像素，请缩小选区')
  const tick = pace(progress)
  const sink = write ? new ScanPLY(basis) : undefined
  let frame: number | undefined, depth: Raster | undefined, lateral: Raster | undefined
  let points = 0,
    empty = 0
  for (let line = top; line < bottom; line++) {
    if ((line - top) % 16 === 0 || right - left >= 16384) await tick((line - top) / rows)
    const p = sourceAt(ds, line, basis.lag)
    if (frame !== p.frame) {
      frame = p.frame
      depth = await engine.layer(frame, 'height')
      lateral = ds.paired ? await engine.layer(frame, 'x') : undefined
    }
    const before = points
    if (depth && (!ds.paired || lateral)) {
      const y = displacement(basis, pulses[line])
      for (let col = left; col < right; col++) {
        const i = p.row * ds.cols + col
        if (!validAt(depth, lateral, i, settings, ds)) continue
        const source = lateral ? channelAt(lateral, i) : (axisX(depth, i, col) ?? col)
        if (!Number.isFinite(source)) continue
        const u = x * source,
          h = z * channelAt(depth, i)
        check(Number.isFinite(u) && Number.isFinite(h), '标定后的点坐标超出范围')
        check(++points <= vertexLimit, '实测点超过 200 万，请缩小选区')
        sink?.add(u, y, h, col, line, pulses[line])
      }
    }
    if (points === before) empty++
  }
  check(points, '当前区域没有有效高度点')
  await tick(1, true)
  return { rows, total, points, empty, ply: sink?.finish() }
}

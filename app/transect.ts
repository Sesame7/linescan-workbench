import {
  check,
  lineCount,
  recordAt,
  sourceAt,
  type Location,
  type Options,
  type Section,
  type Scalar,
  type Dataset,
  type Raster,
} from './model.ts'
import { readSection } from './raster.ts'
import type { Engine } from './data.ts'
import { pace, type Progress } from './window.ts'
import type { Scale } from './scale.ts'

export type Segment = { a: Location; b: Location }
export type Transect = Segment & { sourceX?: Float64Array; frame?: Float64Array; row?: Float64Array }
export type SavedPath = Transect & { scale: Scale; frame: Float64Array; row: Float64Array }
export type TransectJob = Segment & { channel: Scalar; settings: Options }

export function sampleCount({ a, b }: Segment) {
  return 1 + Math.max(Math.abs(b.col - a.col), Math.abs(b.line - a.line))
}
/** Nearest native sample at uniform intervals of the dominant axis. Rounding
 * exact half-pixels toward the larger index is independent of draw direction. */
export function along({ a, b }: Segment, k: number, n: number): Location {
  return {
    line: a.line + Math.round((k * (b.line - a.line)) / (n - 1)),
    col: a.col + Math.round((k * (b.col - a.col)) / (n - 1)),
  }
}
export function location(s: Section, k: number) {
  return s.path ? along(s.path, k, s.values.length) : { line: s.line, col: k }
}
export function nearest(s: Section, p: Location) {
  if (!s.path) return p.col
  const { a, b } = s.path,
    dx = b.col - a.col,
    dy = b.line - a.line
  const f = ((p.col - a.col) * dx + (p.line - a.line) * dy) / (dx * dx + dy * dy)
  return Math.max(0, Math.min(s.values.length - 1, Math.round(f * (s.values.length - 1))))
}
/** The path belongs to the image plane. An irregular measured X does not
 * turn an oblique pixel path into a calibrated mechanical cross-section. */
export function pathScale({ a, b }: Segment, cal: Scale) {
  const dx = b.col - a.col,
    dy = b.line - a.line
  if (!dx) return cal.pitch
  if (!dy) return cal.column
  if (cal.column && cal.pitch) return Math.hypot(dx * cal.column, dy * cal.pitch) / Math.hypot(dx, dy)
}
export async function transect(engine: Engine, job: TransectJob, progress?: Progress): Promise<Section> {
  const { a, b, settings, channel } = job
  const ds = engine.active
  for (const p of [a, b])
    check(
      p &&
        Number.isSafeInteger(p.line) &&
        p.line >= 0 &&
        p.line < lineCount(ds) &&
        Number.isSafeInteger(p.col) &&
        p.col >= 0 &&
        p.col < ds.cols,
      '剖线端点超出范围',
    )
  const n = sampleCount(job)
  check(n >= 2 && n <= 1_000_000, '剖线需要 2 至 100 万个采样位置')
  check((channel === 'height' || channel === 'image') && ds.defaults[channel], '缺少剖线通道')
  const lag = channel === 'height' ? settings.offset : 0
  const x = new Float64Array(n),
    values = new Float64Array(n).fill(NaN),
    valid = new Uint8Array(n)
  const sourceX =
    channel === 'height' && (ds.paired || ds.axis) ? new Float64Array(n).fill(NaN) : undefined
  const y = channel === 'height' && ds.coordinates ? new Float64Array(n).fill(NaN) : undefined
  const path = { a, b, sourceX }
  const tick = pace(progress)
  const pixel: Section = {
    line: 0,
    channel,
    values: new Float64Array(1),
    valid: new Uint8Array(1),
    x: sourceX ? new Float64Array(1) : undefined,
  }
  const distance = Math.hypot(b.col - a.col, b.line - a.line)
  let frame: number | undefined, r: Raster | undefined, u: Raster | undefined
  for (let i = 0; i < n; i++) {
    if ((i & 4095) === 0) await tick(i / n)
    const p = along(job, i, n)
    const loc = sourceAt(ds, p.line, lag)
    if (frame !== loc.frame) {
      frame = loc.frame
      r = await engine.layer(frame, channel)
      u = ds.paired && channel === 'height' ? await engine.layer(frame, 'x') : undefined
      await tick(i / n)
    }
    x[i] = (distance * i) / (n - 1)
    if (!r) continue
    readSection(ds, settings, r, u, loc.row, p.col, pixel)
    values[i] = pixel.values[0]
    valid[i] = pixel.valid[0]
    if (sourceX) sourceX[i] = pixel.x![0]
    if (y && r.worldY) y[i] = r.worldY[loc.row * ds.cols + p.col]
  }
  await tick(1, true)
  return { line: a.line, path, channel, x, values, valid, ...(y && { y }) }
}

export function pathCsv(s: Section, ds: Dataset, lag: number, cal: Scale) {
  check(s.path && s.x, '没有可导出的剖线')
  const factor = pathScale(s.path, cal)
  const number = (v?: number) => (v != null && Number.isFinite(v) ? v : '')
  const name = ds.ordinate ?? (s.channel === 'image' ? 'gray' : ds.paired ? 'range' : 'z')
  const rows = [
    'sample,frame,row,column,scan_line,projected_px,projected_mm,x,' +
      name +
      ',valid,column_mm,line_mm,z_mm' +
      (s.y ? ',y' : ''),
  ]
  for (let k = 0; k < s.values.length; k++) {
    const p = location(s, k),
      src =
        s.path.frame && s.path.row
          ? { frame: s.path.frame[k], row: s.path.row[k] }
          : recordAt(ds, p.line, s.channel === 'height' ? lag : 0)
    rows.push(
      [
        k,
        src.frame,
        src.row,
        p.col,
        p.line,
        s.x[k],
        factor ? s.x[k] * factor : '',
        number(s.path.sourceX?.[k]),
        number(s.values[k]),
        s.valid[k],
        cal.column,
        cal.pitch,
        cal.z,
        ...(s.y ? [number(s.y[k])] : []),
      ].join(','),
    )
  }
  return rows.join('\r\n') + '\r\n'
}

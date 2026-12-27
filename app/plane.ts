import type { Engine } from './data.ts'
import { axisX, channelAt, validAt } from './raster.ts'
import { check, lineCount, sourceAt, rowsForFrame, type Methods } from './model.ts'
import { Errors, PlaneMoments, signedDistance, type PlaneResult } from './geometry.ts'
import { minimumSlab, slabLimit } from './slab.ts'

/** The first pass fits a plane, the second evaluates its signed perpendicular errors.
 * Visit all retained source samples. Display decimation must never affect the result. */
export async function planeInBox(
  engine: Engine,
  { box, settings, axes }: Methods['plane']['args'],
  progress?: (done: number, total: number) => void,
): Promise<PlaneResult> {
  const ds = engine.active,
    { top, bottom, left, right } = box
  check(
    settings.height &&
      top >= 0 &&
      bottom <= lineCount(ds) &&
      bottom > top &&
      left >= 0 &&
      right <= ds.cols &&
      right > left,
    '测量范围超出高度图',
  )
  const total = (bottom - top) * (right - left)
  const moments = new PlaneMoments(),
    errors = new Errors()
  let previous = performance.now()
  const visit = async (
    pass: number,
    fn: (x: number, y: number, z: number, line: number, col: number, index: number) => void,
  ) => {
    const { offset } = settings
    let line = top,
      count = 0
    while (line < bottom) {
      const { frame, row } = sourceAt(ds, line, offset)
      const end = Math.min(bottom, line + rowsForFrame(ds, frame) - row)
      const r = await engine.layer(frame, 'height')
      const x = ds.paired ? await engine.layer(frame, 'x') : undefined
      if (!r || (ds.paired && !x)) {
        line = end
        continue
      }
      for (let i = row; line < end; i++, line++) {
        for (let col = left; col < right; col++) {
          const k = i * ds.cols + col
          if (!validAt(r, x, k, settings, ds)) continue
          const u = x ? channelAt(x, k) : (axisX(r, k, col) ?? col)
          fn(u * axes.x, (r.worldY?.[k] ?? line) * axes.y, channelAt(r, k) * axes.z, line, col, count)
          count++
        }
        if ((line & 15) === 15 && performance.now() - previous > 35) {
          await new Promise<void>(resolve => setTimeout(resolve, 0))
          progress?.(pass * total + (line + 1 - top) * (right - left), 2 * total)
          previous = performance.now()
        }
      }
    }
    return count
  }
  progress?.(0, 2 * total)
  const n = await visit(0, (x, y, z) => moments.add(x, y, z))
  const plane = moments.solve()
  progress?.(total, 2 * total)
  const values = n > 3 && n <= slabLimit ? new Float64Array(n * 3) : undefined
  const locations = values && new Float64Array(n)
  const n2 = await visit(1, (x, y, z, line, col, i) => {
    errors.add(signedDistance(plane, x, y, z))
    if (values && locations) {
      values[3 * i] = x
      values[3 * i + 1] = y
      values[3 * i + 2] = z
      locations[i] = (line - top) * (right - left) + col - left
    }
  })
  check(n === n2, '测量期间有效点数发生变化')
  const result: PlaneResult = { ...plane, ...errors.result(), total }
  if (values && locations) {
    const slab = minimumSlab(values, plane.normal)
    const contact = async (i: number) => {
      const line = top + Math.floor(locations[i] / (right - left)),
        col = left + (locations[i] % (right - left))
      const { frame, row } = sourceAt(ds, line, settings.offset),
        k = row * ds.cols + col
      const r = await engine.layer(frame, 'height'),
        x = ds.paired ? await engine.layer(frame, 'x') : undefined
      const issue = '测量期间有效点数发生变化'
      check(r && validAt(r, x, k, settings, ds), issue)
      const raw = {
        x: x ? channelAt(x, k) : (axisX(r, k, col) ?? col),
        y: r.worldY?.[k] ?? line,
        z: channelAt(r, k),
      }
      check(
        raw.x * axes.x === values[3 * i] &&
          raw.y * axes.y === values[3 * i + 1] &&
          raw.z * axes.z === values[3 * i + 2],
        issue,
      )
      const k3 = 3 * i
      return {
        line,
        col,
        raw,
        residual: signedDistance(plane, values[k3], values[k3 + 1], values[k3 + 2]),
      }
    }
    const low = await contact(slab.low)
    slab.contacts = [low, slab.high === slab.low ? low : await contact(slab.high)]
    result.slab = slab
  }
  progress?.(2 * total, 2 * total)
  return result
}

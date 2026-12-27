import type { Engine } from './data.ts'
import { rejection, sourceAt, type Raster } from './model.ts'

/** Native image and range rows have independent frame boundaries. Cache one
 * row's source frames at a time, including a frame that is actually absent. */
export function sourceRows(engine: Engine, offset: number) {
  const ds = engine.active
  let gray: Raster | undefined, depth: Raster | undefined, x: Raster | undefined
  let af: number | undefined, rf: number | undefined
  return async (line: number) => {
    const a = sourceAt(ds, line),
      r = sourceAt(ds, line, offset)
    const changed = af !== a.frame
    if (ds.defaults.image && changed) {
      gray = await engine.layer(a.frame, 'image')
      af = a.frame
    }
    if (ds.defaults.height && rf !== r.frame) {
      depth = await engine.layer(r.frame, 'height')
      x = ds.paired ? await engine.layer(r.frame, 'x') : undefined
      rf = r.frame
    }
    return { a, r, gray, depth, x, changed }
  }
}

export function imageFlag(gray: Raster, k: number) {
  if (gray.absent?.[k]) return rejection.absent
  const { channels, data } = gray
  const p = k * channels,
    v = data[p]
  return !Number.isFinite(v) ||
    v === gray.invalid ||
    (gray.mask && !gray.mask[k]) ||
    (channels % 2 === 0 && !data[p + channels - 1]) ||
    (channels >= 3 && (!Number.isFinite(data[p + 1]) || !Number.isFinite(data[p + 2])))
    ? rejection.invalid
    : 0
}

// NPZ stores channel samples as doubles. Preserve the source color range so
// that a dark crop of an 8-bit image is not stretched on a second export.
export function imageWhite(r: Raster) {
  if (r.channels < 3 || r.white !== undefined) return r.white
  if (r.data instanceof Uint8Array || r.data instanceof Uint8ClampedArray) return 255
  if (r.data instanceof Uint16Array) return 65535
}

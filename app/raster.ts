import { rejection, type Dataset, type Raster, type Options, type Section } from './model.ts'

export function whiteOf(r: Raster) {
  return (
    r.white ?? (r.data instanceof Uint8Array || r.data instanceof Uint8ClampedArray ? 255 : undefined)
  )
}
/** Texture and luminance consumers must agree on all channel masks, including
 * partial RGB returns. A raw reading remains available even when excluded. */
export function imageFlag(r: Raster, k: number) {
  if (r.absent?.[k]) return rejection.absent
  const { channels, data } = r
  const p = k * channels,
    v = data[p]
  if (!Number.isFinite(v) || v === r.invalid || (r.mask && !r.mask[k])) return rejection.invalid
  if (channels === 1) return 0
  if (channels % 2 === 0) {
    const a = data[p + channels - 1]
    if (!(a > 0) || !Number.isFinite(a)) return rejection.invalid
  }
  return channels >= 3 && (!Number.isFinite(data[p + 1]) || !Number.isFinite(data[p + 2]))
    ? rejection.invalid
    : 0
}
function luminance(r: Raster, k: number) {
  if (r.channels < 3) return channelAt(r, k)
  const i = k * r.channels
  return 0.2126 * r.data[i] + 0.7152 * r.data[i + 1] + 0.0722 * r.data[i + 2]
}
export function intensityAt(r: Raster, k: number) {
  return imageFlag(r, k) ? NaN : luminance(r, k)
}
/** Skip per-pixel channel and mask checks in dense scalar scans. Callers
 * still check for non-finite values in floating-point buffers. */
export function scalarBuffer(r: Raster) {
  return r.channels === 1 && !r.mask && !r.absent && r.invalid === undefined ? r.data : undefined
}
export function channelAt(data: Raster, at: number) {
  const pos = at * data.channels
  if (data.channels % 2 === 0 && !data.data[pos + data.channels - 1]) return NaN
  return data.data[pos]
}
export function axisX(r: Raster, k: number, col: number) {
  return r.axis?.[r.axis.length > r.width ? k : col]
}
export function rejectionAt(r: Raster, x: Raster | undefined, k: number, options: Options, ds: Dataset) {
  const v = channelAt(r, k)
  if (r.absent?.[k]) return rejection.absent
  let flags = !Number.isFinite(v) || v === r.invalid || (r.mask && !r.mask[k]) ? rejection.invalid : 0
  if (v === options.missing) flags |= rejection.missing
  if ((options.floor !== null && v < options.floor) || (options.ceiling !== null && v > options.ceiling))
    flags |= rejection.range
  if (x) {
    const c = channelAt(x, k)
    if (
      !Number.isFinite(c) ||
      c === x.invalid ||
      (x.mask && !x.mask[k]) ||
      (ds.presets && (c === -1 || c === -1e6))
    )
      flags |= rejection.x
  } else if (
    ds.paired ||
    (ds.axis && !r.axis) ||
    (r.axis && !Number.isFinite(axisX(r, k, k % r.width))) ||
    (r.worldY && !Number.isFinite(r.worldY[k]))
  )
    flags |= rejection.x
  return flags
}
export function validAt(r: Raster, x: Raster | undefined, k: number, options: Options, ds: Dataset) {
  return rejectionAt(r, x, k, options, ds) === 0
}
/** Shared by the interactive section and the full-resolution, sequential reader.
 * Only the requested columns are copied. The sweep reuses these three buffers. */
export function readSection(
  ds: Dataset,
  settings: Options,
  r: Raster,
  x: Raster | undefined,
  row: number,
  left: number,
  section: Section,
) {
  const { values, valid, channel, x: axis } = section
  for (let i = 0; i < values.length; i++) {
    const col = left + i
    const k = row * ds.cols + col
    values[i] = luminance(r, k)
    valid[i] = Number(
      channel === 'image'
        ? !imageFlag(r, k) && Number.isFinite(values[i])
        : validAt(r, x, k, settings, ds),
    )
    if (axis) axis[i] = x ? channelAt(x, k) : (axisX(r, k, col) ?? NaN)
  }
}

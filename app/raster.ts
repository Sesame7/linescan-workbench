import { rejection, type Dataset, type Raster, type Options, type Section } from './model.ts'

export function whiteOf(r: Raster) {
  return (
    r.white ?? (r.data instanceof Uint8Array || r.data instanceof Uint8ClampedArray ? 255 : undefined)
  )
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
    values[i] =
      r.channels >= 3
        ? 0.2126 * r.data[k * r.channels] +
          0.7152 * r.data[k * r.channels + 1] +
          0.0722 * r.data[k * r.channels + 2]
        : channelAt(r, k)
    const visible =
      (!r.mask || !!r.mask[k]) && (r.channels % 2 === 1 || !!r.data[k * r.channels + r.channels - 1])
    valid[i] =
      visible &&
      Number.isFinite(values[i]) &&
      values[i] !== r.invalid &&
      (channel === 'image' || validAt(r, x, k, settings, ds))
        ? 1
        : 0
    if (axis) axis[i] = x ? channelAt(x, k) : (axisX(r, k, col) ?? NaN)
  }
}

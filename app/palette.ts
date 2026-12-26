import { clamp, type Palette, type Raster, type Stretch, quantiles } from './model.ts'

export const palettes: Record<Palette, number[][]> = {
  lagoon: [
    [251, 123, 61],
    [255, 190, 92],
    [249, 223, 139],
    [160, 223, 165],
    [64, 211, 193],
    [36, 163, 197],
    [41, 109, 185],
    [65, 71, 152],
    [59, 39, 101],
  ],
  heat: [
    [23, 20, 55],
    [58, 49, 121],
    [132, 67, 154],
    [199, 70, 119],
    [243, 111, 75],
    [252, 178, 76],
    [252, 244, 167],
  ],
  mono: [
    [18, 24, 31],
    [247, 249, 251],
  ],
}
const tables = new Map<string, Uint8ClampedArray>()
export function colorTable(id: Palette) {
  if (!tables.has(id)) {
    const colors = palettes[id],
      out = new Uint8ClampedArray(256 * 3)
    for (let i = 0; i < 256; i++) {
      const t = (i / 255) * (colors.length - 1),
        j = Math.min(Math.floor(t), colors.length - 2)
      for (let c = 0; c < 3; c++)
        out[i * 3 + c] = colors[j][c] + (colors[j + 1][c] - colors[j][c]) * (t - j)
    }
    tables.set(id, out)
  }
  return tables.get(id)!
}
export function scaleFor(
  r: Raster,
  kind: 'image' | 'height',
  known: boolean,
  missing: number | null,
): Stretch {
  const values: number[] = []
  const { channels, data } = r
  // Avoid aliasing a sensor with valid returns on every other column.
  const stride = Math.max(1, Math.floor((r.width * r.height) / 54000)) | 1
  for (let i = 0; i < data.length; i += stride * channels) {
    if (r.mask && !r.mask[i / channels]) continue
    if (channels % 2 === 0 && !data[i + channels - 1]) continue
    const v = data[i]
    if (
      Number.isFinite(v) &&
      v !== r.invalid &&
      (kind === 'image' || (v !== missing && (!known || v > 0)))
    )
      values.push(v)
  }
  const range = quantiles(values, 0.008, 0.995)
  const rgb = channels >= 3
  if (kind === 'image' && rgb) {
    range.low = 0
    range.high =
      data instanceof Uint16Array
        ? 65535
        : data instanceof Float32Array || data instanceof Float64Array
          ? Math.max(1, range.max)
          : 255
  } else if (kind === 'image' && known) {
    range.low = 0
    range.high = 180
  } else if (kind === 'image' && data.BYTES_PER_ELEMENT === 1 && !(data instanceof Int8Array)) {
    range.low = 0
    range.high = 255
  } else if (kind === 'height' && known) {
    range.low = 950
    range.high = 1650
  }
  return { ...range, type: r.format, rgb, gamma: kind === 'image' && known ? 1.45 : 1 }
}
export function colorIndex(value: number, st: Stretch) {
  const t = clamp((value - st.low) / (st.high - st.low), 0, 1)
  return Math.round(255 * (st.gamma === 1 ? t : Math.pow(t, 1 / st.gamma)))
}
export function rawPixel(r: Raster, k: number) {
  const i = k * r.channels
  return Array.from(r.data.subarray(i, i + r.channels))
}

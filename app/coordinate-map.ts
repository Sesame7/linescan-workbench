import { type Raster, type Decoded, type TextMode } from './model.ts'

export function coordinateName(path: string) {
  return /(?:^|\/)xyz\/[^/]+\.(?:tiff?|npy)$|(?:^|[\/_. -])xyz(?:[_.-]?\d+)?\.(?:tiff?|npy)$/i.test(path)
}
export const mapMode = (mode: TextMode) => mode === 'map' || mode === 'map0'
export function canMap(r: Raster) {
  return r.channels === 3 && (r.data instanceof Float32Array || r.data instanceof Float64Array)
}

/** Reinterpret an organized float raster once, on decode. Preserve invalid and
 * zero coordinates as data, with a separate mask for measurements. */
export function interpretMap(r: Decoded, path: string, mode: TextMode): Decoded {
  if (r.kind !== 'raster' || !canMap(r) || !/\.(?:tiff?|npy)$/i.test(path)) return r
  const coordinates = mapMode(mode) ? mode : mode === 'auto' && coordinateName(path) ? 'map' : undefined
  if (!coordinates) return r
  const { width, height, data, format } = r
  const n = width * height
  const axis = new Float64Array(n),
    worldY = new Float64Array(n)
  const z = data instanceof Float32Array ? new Float32Array(n) : new Float64Array(n)
  const mask = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = (axis[i] = data[3 * i]),
      b = (worldY[i] = data[3 * i + 1]),
      c = (z[i] = data[3 * i + 2])
    if (
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      Number.isFinite(c) &&
      !(coordinates === 'map0' && a === 0 && b === 0 && c === 0)
    )
      mask[i] = 1
  }
  return {
    kind: 'raster',
    width,
    height,
    channels: 1,
    mode: 'height',
    format: format + ' · XYZ',
    data: z,
    axis,
    worldY,
    coordinates,
    mask,
    ordinate: 'z',
    note: r.note,
  }
}

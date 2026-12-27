import { shape, type MapMode, type Raster, type Decoded, type TextMode } from './model.ts'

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
  const map = coordinateMap(width, height, coordinates, format, data instanceof Float32Array)
  for (let i = 0; i < width * height; i++) map.set(i, data[3 * i], data[3 * i + 1], data[3 * i + 2])
  map.raster.note = r.note
  return map.raster
}

/** Write each original record exactly once. Keep holes at their camera pixel. */
export function coordinateMap(
  width: number,
  height: number,
  coordinates: MapMode,
  format: string,
  float32 = false,
) {
  shape(width, height, 3)
  const n = width * height
  const axis = new Float64Array(n),
    worldY = new Float64Array(n)
  const z = float32 ? new Float32Array(n) : new Float64Array(n)
  const mask = new Uint8Array(n)
  function set(i: number, a: number, b: number, c: number) {
    axis[i] = a
    worldY[i] = b
    z[i] = c
    if (
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      Number.isFinite(c) &&
      !(coordinates === 'map0' && a === 0 && b === 0 && c === 0)
    )
      mask[i] = 1
  }
  const raster: Raster = {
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
  }
  return { raster, set }
}

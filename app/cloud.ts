import {
  check,
  clamp,
  quantiles,
  rangeOK,
  measuredZ,
  rejection,
  sourceAt,
  type Bounds,
  type Cloud,
  type Options,
  type Points,
  type Raster,
} from './model.ts'
import { axisX, channelAt, validAt, rejectionAt } from './raster.ts'
import type { Engine } from './data.ts'
import { relief } from './pixels.ts'
import { filterTrace } from './scan-vertices.ts'

const budget = 1_100_000
export const meshCapacity = 2_000_000
function listCloud(p: Points, options: Options, mesh: boolean): Cloud {
  const values = p.xyz
  const derived = p.mesh?.edits
  const height = (i: number) => (!mesh ? measuredZ(p, i) : values[i * 3 + 2])
  const z: number[] = []
  const n = values.length / 3
  let filtered = 0
  for (let i = 0; i < n; i++) {
    const h = height(i)
    if (rangeOK(h, options)) {
      if (filtered % Math.max(1, Math.floor(n / 50000)) === 0) z.push(h)
      filtered++
    }
  }
  check(filtered, '没有落在筛选范围内的点')
  const { low, high } = quantiles(z)
  if (mesh) check(p.mesh && filtered <= meshCapacity, '网格超过 200 万顶点，请缩小筛选范围')
  const sampled = Math.min(filtered, mesh ? meshCapacity : budget)
  const xyz = new Float64Array(sampled * 3)
  const sourceIds = new Uint32Array(sampled)
  const rgb = p.rgb ? new Uint8Array(xyz.length) : undefined
  const intensity =
    p.intensity instanceof Uint16Array
      ? new Uint16Array(sampled)
      : p.intensity
        ? new Float64Array(sampled)
        : undefined
  let j = 0,
    count = 0
  for (let i = 0; i < values.length && j < sampled; i += 3) {
    const z = height(i / 3)
    if (!rangeOK(z, options)) continue
    if (count++ < Math.floor((j * filtered) / sampled)) continue
    sourceIds[j] = i / 3
    if (intensity) intensity[j] = p.intensity![i / 3]
    xyz[j * 3] = values[i]
    xyz[j * 3 + 1] = values[i + 1]
    xyz[j * 3 + 2] = z
    if (rgb && p.rgb) {
      rgb[j * 3] = p.rgb[i]
      rgb[j * 3 + 1] = p.rgb[i + 1]
      rgb[j * 3 + 2] = p.rgb[i + 2]
    }
    j++
  }
  const result: Cloud = {
    xyz,
    rgb,
    intensity,
    sourceIds,
    trace: p.trace && filterTrace(p.trace, sourceIds),
    pointOffset: p.pointOffset,
    step: Math.ceil(filtered / sampled),
    total: filtered,
    sampled,
    low,
    high,
  }
  if (mesh && p.mesh) {
    // Filtering may remove vertices. Reject their incident faces without reconnecting across the gap.
    const map = new Uint32Array(n)
    for (let j = 0; j < sampled; j++) map[sourceIds[j]] = j + 1
    const src = p.mesh.faces
    const faces = new Uint32Array(src.length)
    let used = 0
    for (let k = 0; k < src.length; k += 3) {
      const a = map[src[k]],
        b = map[src[k + 1]],
        c = map[src[k + 2]]
      if (a && b && c) {
        faces[used++] = a - 1
        faces[used++] = b - 1
        faces[used++] = c - 1
      }
    }
    check(used, '筛选后没有完整的三角形')
    result.mesh = { faces: faces.subarray(0, used) }
    if (derived) {
      const codes = Uint8Array.from(sourceIds, i => derived.codes[i])
      const raw = Float64Array.from(sourceIds, i => derived.raw[i])
      let smoothed = 0,
        filled = 0
      for (const v of codes)
        if (v === 1) smoothed++
        else if (v === 2) filled++
      result.mesh.edits = { codes, raw, smoothed, filled }
    }
  }
  if (p.sourceIds) for (let k = 0; k < sampled; k++) sourceIds[k] = p.sourceIds[sourceIds[k]]
  return result
}
/** Bounds are in acquisition order, with half-open line and column intervals. */
export async function makeCloud(
  engine: Engine,
  area: Bounds,
  settings: Options,
  progress: (done: number, total: number) => void = () => {},
  grid?: Int32Array,
): Promise<Cloud> {
  if (engine.points) return listCloud(engine.points, settings, !!grid)
  const ds = engine.active,
    w = ds.cols,
    h = ds.rows
  const { left, right, top, bottom } = area
  const lag = settings.offset
  const span = (right - left) * (bottom - top)
  check(settings.height && span > 0 && left >= 0 && right <= w, '当前区域没有高度信息')
  const { low, high } = settings.height
  const step = grid
    ? 1
    : Math.max(
        1,
        Math.ceil(Math.sqrt(span / budget)),
        Math.ceil((bottom - top) / budget),
        Math.ceil((right - left) / budget),
      )
  const size = grid
    ? Math.min(meshCapacity, span)
    : Math.ceil((right - left) / step) * Math.ceil((bottom - top) / step)
  const xyz = new Float64Array(size * 3),
    origin = new Uint32Array(size * 2),
    light = new Uint8Array(size)
  const channels = settings.image?.rgb ? 3 : 1
  const texture = settings.image
    ? { samples: new Float64Array(size * channels), channels, inverted: false, unmatched: 0 }
    : undefined
  let imageFrame: number | undefined, image: Raster | undefined
  const startFrame = ds.first + Math.floor((top + lag) / h),
    lastFrame = ds.first + Math.floor((bottom + lag - 1) / h)
  let n = 0
  for (let frame = startFrame; frame <= lastFrame; frame++) {
    progress(frame - startFrame, lastFrame - startFrame + 1)
    const r = await engine.layer(frame, 'height')
    if (!r) continue
    const x = await engine.layer(frame, 'x')
    if (!x && ds.paired) continue
    const start = (frame - ds.first) * h - lag
    const y0 = top + Math.max(0, Math.ceil((start - top) / step)) * step
    for (let y = y0; y < Math.min(bottom, start + r.height); y += step) {
      const row = Math.min(y + Math.floor(step / 2), bottom - 1, start + r.height - 1) - start
      const line = start + row
      let imageBase = 0
      if (texture) {
        // Line coordinates already include the range lag. Fetch the original image with no second offset.
        const where = sourceAt(ds, line)
        imageBase = where.row * w
        if (imageFrame !== where.frame) {
          imageFrame = where.frame
          // A missing or unreadable texture must not remove measured points.
          try {
            image = await engine.layer(imageFrame, 'image')
          } catch {
            image = undefined
          }
          if (image) texture.inverted = !!image.inverted
        }
      }
      for (let col = left; col < right; col += step) {
        let j = Math.min(col + (step >> 1), right - 1)
        let k = row * w + j
        const reason = rejectionAt(r, x, k, settings, ds)
        if (reason) {
          if (
            grid &&
            !(reason & (rejection.invalid | rejection.missing | rejection.absent)) &&
            reason & rejection.range
          )
            grid[(line - top) * (right - left) + j - left] = -1
          if (step === 1) continue
          // Alternating invalid returns are common. Seek a real pair in the same cell.
          const end = Math.min(right, col + step)
          let found = false
          for (let d = col; d < end; d += Math.max(1, Math.floor(step / 6))) {
            if (validAt(r, x, row * w + d, settings, ds)) {
              j = d
              k = row * w + j
              found = true
              break
            }
          }
          if (!found) continue
        }
        const v = channelAt(r, k)
        const u = x ? channelAt(x, k) : (axisX(r, k, j) ?? j * settings.step)
        if (!Number.isFinite(u)) continue
        if (grid) {
          check(n < size, '网格超过 200 万顶点，请缩小选区')
          grid[(line - top) * (right - left) + j - left] = n + 1
        }
        xyz[n * 3] = u
        xyz[n * 3 + 1] = r.worldY?.[k] ?? line * settings.pitch
        xyz[n * 3 + 2] = v
        origin[n * 2] = j
        origin[n * 2 + 1] = line
        light[n] = clamp(Math.round(160 * relief(r, k, v, step, high - low)), 0, 255)
        if (texture) {
          const pixel = imageBase + j
          const v = image ? channelAt(image, pixel) : NaN
          if (
            image &&
            (!image.mask || image.mask[pixel]) &&
            Number.isFinite(v) &&
            v !== image.invalid &&
            image.channels >= channels
          ) {
            texture.samples[n * channels] = v
            if (channels === 3) {
              texture.samples[n * 3 + 1] = image.data[pixel * image.channels + 1]
              texture.samples[n * 3 + 2] = image.data[pixel * image.channels + 2]
            }
          } else {
            texture.samples[n * channels] = NaN
            texture.unmatched++
          }
        }
        n++
      }
    }
  }
  check(n > 0, '当前区域没有有效点，请调整范围或选区')
  if (texture) texture.samples = texture.samples.subarray(0, n * channels)
  return {
    xyz: xyz.subarray(0, n * 3),
    origin: origin.subarray(0, n * 2),
    light: light.subarray(0, n),
    texture,
    low,
    high,
    step,
    total: span,
    sampled: n,
  }
}

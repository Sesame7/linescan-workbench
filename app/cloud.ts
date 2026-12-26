import {
  check,
  clamp,
  quantiles,
  rangeOK,
  sourceAt,
  type Bounds,
  type Cloud,
  type Options,
  type Points,
  type Raster,
} from './model.ts'
import { channelAt, validAt, type Engine } from './data.ts'
import { relief } from './pixels.ts'

const budget = 1_100_000
function listCloud(p: Points, options: Options): Cloud {
  const values = p.xyz
  const z: number[] = []
  const n = values.length / 3
  let filtered = 0
  for (let i = 0; i < n; i++) {
    const h = values[i * 3 + 2]
    if (rangeOK(h, options)) {
      if (filtered % Math.max(1, Math.floor(n / 50000)) === 0) z.push(h)
      filtered++
    }
  }
  check(filtered, '没有落在筛选范围内的点')
  const { low, high } = quantiles(z)
  const sampled = Math.min(filtered, budget)
  const xyz = new Float64Array(sampled * 3)
  const sourceIds = new Uint32Array(sampled)
  const rgb = p.rgb ? new Uint8Array(xyz.length) : undefined
  let j = 0,
    count = 0
  for (let i = 0; i < values.length && j < sampled; i += 3) {
    if (!rangeOK(values[i + 2], options)) continue
    if (count++ < Math.floor((j * filtered) / sampled)) continue
    sourceIds[j] = i / 3
    xyz[j * 3] = values[i]
    xyz[j * 3 + 1] = values[i + 1]
    xyz[j * 3 + 2] = values[i + 2]
    if (rgb && p.rgb) {
      rgb[j * 3] = p.rgb[i]
      rgb[j * 3 + 1] = p.rgb[i + 1]
      rgb[j * 3 + 2] = p.rgb[i + 2]
    }
    j++
  }
  return {
    xyz,
    rgb,
    sourceIds,
    step: Math.ceil(filtered / sampled),
    total: filtered,
    sampled,
    low,
    high,
  }
}
/** Bounds are in acquisition order, with half-open line and column intervals. */
export async function makeCloud(
  engine: Engine,
  area: Bounds,
  settings: Options,
  progress: (done: number, total: number) => void = () => {},
): Promise<Cloud> {
  if (engine.points) return listCloud(engine.points, settings)
  const ds = engine.active,
    w = ds.cols,
    h = ds.rows
  const { left, right, top, bottom } = area
  const lag = settings.offset
  const span = (right - left) * (bottom - top)
  check(settings.height && span > 0 && left >= 0 && right <= w, '当前区域没有高度信息')
  const { low, high } = settings.height
  const step = Math.max(
    1,
    Math.ceil(Math.sqrt(span / budget)),
    Math.ceil((bottom - top) / budget),
    Math.ceil((right - left) / budget),
  )
  const size = Math.ceil((right - left) / step) * Math.ceil((bottom - top) / step)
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
    for (let y = y0; y < Math.min(bottom, start + h); y += step) {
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
        if (!validAt(r, x, k, settings, ds)) {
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
        const u = x ? channelAt(x, k) : r.axis ? r.axis[j] : j * settings.step
        if (!Number.isFinite(u)) continue
        xyz[n * 3] = u
        xyz[n * 3 + 1] = line * settings.pitch
        xyz[n * 3 + 2] = v
        origin[n * 2] = j
        origin[n * 2 + 1] = line
        light[n] = clamp(Math.round(160 * relief(r, k, v, step, high - low)), 0, 255)
        if (texture) {
          const pixel = imageBase + j
          const v = image ? channelAt(image, pixel) : NaN
          if (image && Number.isFinite(v) && v !== image.invalid && image.channels >= channels) {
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

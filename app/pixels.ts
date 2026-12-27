import { check, clamp, type Options, type Raster, type TileJob } from './model.ts'
import { channelAt } from './raster.ts'
import { colorIndex, colorTable } from './palette.ts'

/** Average only measured samples. At high reductions sample a uniform subgrid per output pixel. */
export function pixels(r: Raster, job: TileJob, settings: Options) {
  const { data, channels: c } = r
  const { left, top, right, bottom } = job.clip ?? { left: 0, top: 0, right: r.width, bottom: r.height }
  check(
    left >= 0 && right <= r.width && left < right && top >= 0 && bottom <= r.height && top < bottom,
    '图块在原图范围外',
  )
  const w = right - left,
    h = bottom - top
  const st = settings[job.channel]
  check(st, '缺少显示范围')
  const bin = Math.max(
    1,
    job.bin,
    Math.ceil(Math.max(w, h) / 8192),
    Math.ceil(Math.sqrt((w * h) / 7_000_000)),
  )
  const width = Math.ceil(w / bin),
    height = Math.ceil(h / bin)
  const result = new Uint8ClampedArray(width * height * 4)
  const depth = job.channel === 'height',
    rgb = c >= 3
  const shade = depth && settings.shade && !job.thumbnail
  const vals = shade ? new Float64Array(width * height) : null
  const lut = colorTable(settings.palette)
  const lookup =
    data.BYTES_PER_ELEMENT === 1 && !(data instanceof Int8Array) && !depth
      ? Uint8Array.from({ length: 256 }, (_, i) => colorIndex(i, st))
      : null
  const inv = r.inverted
  const { floor, ceiling, missing } = settings
  const min = depth ? (floor ?? -Infinity) : -Infinity,
    max = depth ? (ceiling ?? Infinity) : Infinity
  const skip = depth ? missing : null
  const limit = c % 2 === 0 ? (r.alphaMax ?? (data instanceof Uint16Array ? 65535 : 255)) : 1
  // Never sample only one parity of an alternating-return laser image.
  const sub = job.thumbnail ? 5 : depth ? 17 : 10
  const dx = Math.max(1, Math.ceil(w / width / sub)) | 1,
    dy = Math.max(1, Math.ceil(h / height / sub)) | 1
  const x0 = new Uint32Array(width + 1)
  for (let x = 0; x <= width; x++) x0[x] = Math.round((x * w) / width)
  for (let y = 0; y < height; y++) {
    const first = Math.round((y * h) / height),
      end = Math.round(((y + 1) * h) / height)
    for (let x = 0; x < width; x++) {
      const pos = y * width + x,
        to = pos * 4
      let val = 0,
        g = 0,
        b = 0,
        n = 0,
        a = 0
      for (let j = first + (dy >> 1); j < end; j += dy) {
        for (let k = x0[x] + (dx >> 1); k < x0[x + 1]; k += dx) {
          const i = ((j + top) * r.width + left + k) * c
          const v = data[i]
          if (
            v < min ||
            v > max ||
            v === skip ||
            v === r.invalid ||
            !Number.isFinite(v) ||
            (r.mask && !r.mask[i / c])
          )
            continue
          if (c % 2 === 0) {
            const alpha = data[i + c - 1]
            if (!alpha) continue
            a += alpha
          }
          val += v
          if (rgb) {
            g += data[i + 1]
            b += data[i + 2]
          }
          n++
        }
      }
      if (!n) continue
      val /= n
      result[to + 3] = c % 2 ? 255 : (a * 255) / (n * limit)
      const shadeIndex = lookup ? lookup[Math.round(val)] : colorIndex(val, st)
      if (depth) {
        if (vals) vals[pos] = val
        const p = shadeIndex * 3
        result[to] = lut[p]
        result[to + 1] = lut[p + 1]
        result[to + 2] = lut[p + 2]
      } else if (rgb) {
        result[to] = shadeIndex
        result[to + 1] = colorIndex(g / n, st)
        result[to + 2] = colorIndex(b / n, st)
      } else {
        result[to] = result[to + 1] = result[to + 2] = inv ? 255 - shadeIndex : shadeIndex
      }
    }
  }
  if (vals) {
    const range = (st.high - st.low) * 0.004
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = y * width + x
        if (!result[i * 4 + 3]) continue
        // At a frame edge a one-sided derivative keeps continuous surfaces continuous.
        const left = x === 0 ? i : i - 1,
          right = x + 1 === width ? i : i + 1
        const top = y === 0 ? i : i - width,
          bottom = y + 1 === height ? i : i + width
        const gx =
          result[left * 4 + 3] && result[right * 4 + 3]
            ? (vals[right] - vals[left]) * (right - left === 1 ? 2 : 1)
            : 0
        const gy =
          result[top * 4 + 3] && result[bottom * 4 + 3]
            ? (vals[bottom] - vals[top]) * (bottom - top === width ? 2 : 1)
            : 0
        const shadow =
          0.98 - (0.33 * (gx * 0.78 + gy * 0.49)) / Math.sqrt(gx * gx + gy * gy + range * range)
        for (let c = 0; c < 3; c++) result[i * 4 + c] *= clamp(shadow, 0.55, 1.35)
      }
  }
  return { width, height, data: result }
}

/** Lighting only. Missing neighbors never cast shadows. */
export function relief(r: Raster, k: number, height: number, step: number, span: number) {
  const a = (k % r.width) + step < r.width ? channelAt(r, k + step) : height
  const b = k + step * r.width < r.data.length ? channelAt(r, k + step * r.width) : height
  const shadeX = a - height,
    shadeY = b - height
  const u = span * 0.007
  return (
    0.97 -
    0.28 *
      ((Math.abs(shadeX) < span * 0.14 ? shadeX / (u + Math.abs(shadeX)) : 0) * 0.8 +
        (Math.abs(shadeY) < span * 0.14 ? shadeY / (u + Math.abs(shadeY)) : 0) * 0.58)
  )
}

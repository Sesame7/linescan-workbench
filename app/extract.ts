import { rejectionAt, whiteOf } from './raster.ts'
import type { Engine } from './data.ts'
import { checkedBox, pace, type Progress } from './window.ts'
import { checkedScale, checkedSettings, type Scale } from './scale.ts'
import {
  check,
  rejection,
  shape,
  sourceAt,
  version,
  type Options,
  type Bounds,
  type Raster,
} from './model.ts'
import { clocks, cutLimit, cutName, original, sourceMap } from './cut.ts'
import { axisMap, sliceAxis } from './laser-axis.ts'
import { pack } from './pack.ts'
import { asNpy } from './numeric.ts'
import { flatProfile, flatValue, type FlatFile } from './flat-field.ts'
import { motionSettings, cropMotion, samplingError, type Motion } from './motion.ts'

export interface ExtractJob {
  flat?: FlatFile
  box: Bounds
  settings: Options
  scale: Scale
}
const floats = (n: number) => new Float64Array(n).fill(NaN)
const tooLarge = '原值包超过 160 MiB，请框选较小的区域'
const alphaOf = (r: Raster) => r.alphaMax ?? (r.data instanceof Uint16Array ? 65535 : 255)

/** Copy decoded numeric samples before any clipping, texture mapping or
 * display sampling. Rows follow acquisition order, including empty slots. */
export async function extract(engine: Engine, job: ExtractJob, progress?: Progress, sampling?: Motion) {
  const ds = engine.active,
    { settings } = job
  const tick = pace(progress)
  check(!engine.points, '原值包需要扫描行数据')
  const box = checkedBox(ds, job.box),
    { left, top, right, bottom } = box
  check(!sampling || (!ds.cut && !job.flat), '请在原始扫描上按编码器取样')
  const w = right - left,
    h = sampling?.line.length ?? bottom - top,
    n = w * h
  shape(w, h)
  const { image, height } = ds.defaults,
    measured = ds.axis || ds.paired
  const scale = checkedScale(job.scale, ds)
  const laser = ds.cut?.laser
  const table = laser?.axis && sliceAxis(laser.axis, left, right)
  const cfg = checkedSettings(settings, ds)
  const source = sourceMap(ds, sampling ? { ...box, top: 0, bottom: h } : box, cfg.offset)
  const motion = sampling ?? (ds.cut?.motion && cropMotion(ds.cut.motion, box, source.box.top))
  check(!ds.coordinates || (!motion && !job.flat), 'XYZ 坐标图已包含逐点坐标')
  if (motion) {
    scale.pitch = motion.pitch
    if (sampling && scale.z) {
      const interval = motion.pitch / scale.z
      if (interval > 0 && interval < 1e9) cfg.pitch = interval
      if (!measured && scale.column && scale.column / scale.z < 1e9) cfg.step = scale.column / scale.z
    }
  }
  const profile = job.flat ? flatProfile(ds, job.flat) : undefined
  const corrected = profile
    ? { target: profile.target, saturation: profile.file.saturation }
    : ds.cut?.flat
  const estimate = (channels: number) =>
    n * ((image ? channels * 8 + 1 : 0) + (height ? 9 : 0) + (ds.coordinates ? 16 : measured ? 8 : 0)) +
    (8 * h + w) * 8 +
    (corrected ? n * 9 + w * 16 : 0) +
    (motion ? h * 24 : 0) +
    (table ? table.values.length + w * 16 : 0) +
    65536
  check(estimate(image?.rgb ? 3 : 1) <= cutLimit, tooLarge)
  const z = height ? floats(n) : undefined,
    u = ds.paired || ds.coordinates ? floats(n) : undefined,
    y = ds.coordinates ? floats(n) : undefined
  let axis: Float64Array | undefined
  const flags = height ? new Uint8Array(n).fill(rejection.absent) : undefined
  const visible = image ? new Uint8Array(n).fill(rejection.absent) : undefined
  const flat = corrected
    ? {
        raw: floats(n),
        rawFlags: new Uint8Array(n).fill(rejection.absent),
        bias: profile?.bias.slice(left, right) ?? floats(w),
        gain: profile?.gain.slice(left, right) ?? floats(w),
      }
    : undefined
  const sensor: NonNullable<Raster['acquisition']> = {}
  let picture: Float64Array | undefined,
    channels = 0,
    inverted = false,
    white: number | undefined,
    alphaMax = 255
  let gray: Raster | undefined,
    depth: Raster | undefined,
    x: Raster | undefined,
    af: number | undefined,
    rf: number | undefined
  await tick(0, true)
  for (let i = 0; i < h; i++) {
    const sourceLine = sampling ? sampling.line[i] : i + top
    if (!Number.isFinite(sourceLine)) continue
    const a = sourceAt(ds, sourceLine),
      r = sourceAt(ds, sourceLine, cfg.offset)
    if (image && af !== a.frame) {
      af = a.frame
      gray = await engine.layer(af, 'image')
      if (gray) {
        if (corrected)
          check(
            gray.channels === 1 &&
              !gray.inverted &&
              gray.format === ds.defaults.image?.type &&
              whiteOf(gray) === ds.imageWhite,
            '平场要求相同的单通道图像格式',
          )
        if (gray.flat && flat) {
          flat.bias.set(gray.flat.bias.subarray(left, right))
          flat.gain.set(gray.flat.gain.subarray(left, right))
        }
        if (!picture) {
          channels = gray.channels
          check(estimate(channels) <= cutLimit, tooLarge)
          inverted = !!gray.inverted
          alphaMax = alphaOf(gray)
          white = gray.white
          picture = floats(n * channels)
        }
        check(
          channels === gray.channels &&
            inverted === !!gray.inverted &&
            (channels % 2 || alphaMax === alphaOf(gray)) &&
            white === gray.white,
          '图像格式发生变化，请分段导出',
        )
      }
    }
    if (height && rf !== r.frame) {
      rf = r.frame
      depth = await engine.layer(rf, 'height')
      x = ds.paired ? await engine.layer(rf, 'x') : undefined
    }
    const dest = i * w
    if (gray && picture && visible) {
      for (const key of clocks) {
        const field = gray.acquisition?.[key]
        if (field) (sensor[key] ??= floats(h))[i] = field[a.row]
      }
      const start = a.row * ds.cols + left
      picture.set(gray.data.subarray(start * channels, (start + w) * channels), dest * channels)
      for (let j = 0; j < w; j++) {
        const k = start + j,
          p = k * channels,
          v = gray.data[p]
        visible[dest + j] = gray.absent?.[k]
          ? rejection.absent
          : !Number.isFinite(v) ||
              v === gray.invalid ||
              (gray.mask && !gray.mask[k]) ||
              (channels % 2 === 0 && !gray.data[p + channels - 1]) ||
              (channels >= 3 &&
                (!Number.isFinite(gray.data[p + 1]) || !Number.isFinite(gray.data[p + 2])))
            ? rejection.invalid
            : 0
        if (flat) {
          const idx = dest + j
          flat.raw[idx] = gray.flat?.raw[k] ?? v
          flat.rawFlags[idx] = gray.flat?.rawFlags[k] ?? visible[idx]
          if (profile) {
            picture[idx] = visible[idx] ? NaN : flatValue(v, left + j, profile)
            if (!visible[idx] && !Number.isFinite(picture[idx])) visible[idx] = rejection.invalid
          }
        }
      }
    }
    if (z && flags) {
      const start = r.row * ds.cols + left
      if (u && x) u.set(x.data.subarray(start, start + w), dest)
      if (depth) {
        if (y && u) {
          check(depth.axis && depth.worldY, '缺少逐点坐标')
          u.set(depth.axis.subarray(start, start + w), dest)
          y.set(depth.worldY.subarray(start, start + w), dest)
        } else if (ds.axis && !ds.paired && depth.axis && !axis) axis = depth.axis.slice(left, right)
        z.set(depth.data.subarray(start, start + w), dest)
        for (let j = 0; j < w; j++) flags[dest + j] = rejectionAt(depth, x, start + j, settings, ds)
        for (const key of clocks) {
          const field = depth.acquisition?.[key]
          if (field) (sensor[key] ??= floats(h))[i] = field[r.row]
        }
      }
    }
    if ((i & 15) === 15 || w > 32768) await tick(((i + 1) * 0.55) / h)
  }
  const meta = {
    coordinates: ds.coordinates,
    schema: ds.coordinates
      ? 'linescan-workbench/cut-6'
      : motion
        ? 'linescan-workbench/cut-5'
        : table
          ? 'linescan-workbench/cut-4'
          : laser
            ? 'linescan-workbench/cut-3'
            : corrected
              ? 'linescan-workbench/cut-2'
              : 'linescan-workbench/cut-1',
    motion: motion && motionSettings(motion),
    laser: table ? { ...laser, axis: table } : laser,
    flat: corrected,
    version,
    ...source,
    settings: { ...cfg, offset: 0 },
    scale,
    inverted,
    white: corrected ? undefined : white,
    alphaMax,
    rejection,
    sourceFormat: ds.format,
    clockUs: motion ? undefined : ds.embedded?.us || !!ds.recording || undefined,
  }
  const files: [string, Blob][] = [[cutName, asNpy(new TextEncoder().encode(JSON.stringify(meta)))]]
  const save = (name: string, a?: Float64Array | Uint8Array, dims?: number[]) => {
    if (a) files.push([name + '.npy', asNpy(a, dims)])
  }
  if (visible) {
    if (!picture) {
      channels = image?.rgb ? 3 : 1
      picture = floats(n * channels)
    }
    save('image', picture, channels === 1 ? [h, w] : [h, w, channels])
    save('image_flags', visible, [h, w])
  }
  save('height', z, [h, w])
  if (table) save('laser_planes', axisMap(table).pixels, [w, 2])
  if (flat) {
    save('image_raw', flat.raw, [h, w])
    save('image_raw_flags', flat.rawFlags, [h, w])
    save('flat_bias', flat.bias)
    save('flat_gain', flat.gain)
  }
  save('height_flags', flags, [h, w])
  save('x', u, [h, w])
  save('y', y, [h, w])
  if (ds.axis && !ds.paired && !ds.coordinates) save('x_axis', axis ?? floats(w))
  if (!motion) for (const key of clocks) save(key, sensor[key])
  save(
    'column',
    Float64Array.from({ length: w }, (_, j) => source.box.left + j),
  )
  save('line', motion?.line ?? Float64Array.from({ length: h }, (_, i) => source.box.top + i))
  if (motion) {
    const position = (i: number) => (source.box.top + i) * motion.pitch
    save('source_encoder', motion.pulse)
    save(
      'y_mm',
      Float64Array.from({ length: h }, (_, i) => position(i)),
    )
    save(
      'error_mm',
      motion.pulse.map((p, i) => samplingError(motion, p, source.box.top + i)),
    )
  }
  const mapping = { ...source, motion }
  for (const depth of [false, true]) {
    if (depth ? !height : !image) continue
    const frame = new Float64Array(h),
      row = new Float64Array(h)
    for (let i = 0; i < h; i++) {
      const loc = original(mapping, i, depth)
      frame[i] = loc.frame
      row[i] = loc.row
    }
    save(depth ? 'height_frame' : 'frame', frame)
    save(depth ? 'height_row' : 'row', row)
  }
  await tick(0.55, true)
  return pack(
    files,
    (done, total) => progress?.(55 + (45 * done) / total, 100),
    'application/octet-stream',
  )
}

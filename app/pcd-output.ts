import type { Engine } from './data.ts'
import { checkedScale, checkedSettings, spatialAxes, type Scale } from './scale.ts'
import { sourceMap } from './cut.ts'
import { sourceRows, imageWhite } from './source-rows.ts'
import { axisX, channelAt, validAt, imageFlag } from './raster.ts'
import { checkedBox, pace, type Progress } from './window.ts'
import {
  check,
  clamp,
  MAX_POINTS,
  shape,
  version,
  type Dataset,
  type Options,
  type Bounds,
} from './model.ts'

export type PCDJob = { box: Bounds; settings: Options; scale: Scale }

export function pcdUnit(ds: Dataset, opt: Options, scale: Scale) {
  if (!ds.defaults.height || ds.kind === 'profile' || ds.kind === 'points' || ds.pathScale) return
  const { unit } = spatialAxes(ds, opt, scale)
  return unit === 'mm' ? unit : ds.coordinates ? unit : undefined
}

/** Organized, source-order PCD. The only scale conversion is the explicitly
 * calibrated one, independent of point-cloud sampling and display aspect. */
export async function organizedPCD(engine: Engine, job: PCDJob, progress?: Progress) {
  const ds = engine.active,
    scale = checkedScale(job.scale, ds)
  const settings = { ...ds.defaults, ...checkedSettings(job.settings, ds) }
  const unit = pcdUnit(ds, settings, scale)
  check(unit, '有序点云需要逐点 XYZ 或完整的三轴标定')
  const box = checkedBox(ds, job.box, MAX_POINTS)
  const { left, top, right, bottom } = box
  const width = right - left,
    height = bottom - top,
    count = width * height
  check(height > 1, '有序点云至少需要两行')
  shape(width, height, 3)
  const axes = spatialAxes(ds, settings, scale)
  const source = sourceMap(ds, box, settings.offset)
  const { image } = ds.defaults
  const rgb = image?.rgb
  const stride = image ? 32 : 24
  const header = [
    '# .PCD v0.7 - Point Cloud Data file format',
    '# LineScan Workbench ' + version + ' unit ' + (unit === 'mm' ? 'mm' : 'source'),
    '# grid_origin_column_line ' + source.box.left + ' ' + source.box.top,
    '# source_first_frame_rows_lag ' + source.first + ' ' + source.rows + ' ' + source.lag,
    '# xyz_scale ' + axes.x + ' ' + axes.y + ' ' + axes.z,
    '# filter_missing_min_max ' +
      [settings.missing, settings.floor, settings.ceiling].map(v => v ?? 'none').join(' '),
    'VERSION .7',
    'FIELDS x y z' + (rgb ? ' rgb lsw_image_valid' : image ? ' intensity' : ''),
    'SIZE 8 8 8' + (rgb ? ' 4 4' : image ? ' 8' : ''),
    'TYPE F F F' + (rgb ? ' U U' : image ? ' F' : ''),
    'COUNT 1 1 1' + (rgb ? ' 1 1' : image ? ' 1' : ''),
    'WIDTH ' + width,
    'HEIGHT ' + height,
    'VIEWPOINT 0 0 0 1 0 0 0',
    'POINTS ' + count,
    'DATA binary',
    '',
  ].join('\n')
  const chunks: BlobPart[] = [header]
  const block = (start: number) => new DataView(new ArrayBuffer(Math.min(65536, count - start) * stride))
  let buffer = block(0),
    pos = 0,
    written = 0,
    accepted = 0
  const read = sourceRows(engine, settings.offset)
  const tick = pace(progress)
  const colorHigh = ds.imageWhite ?? image?.high ?? 255
  const byte = (v: number) => clamp(Math.round((v * 255) / colorHigh), 0, 255)
  await tick(0, true)
  for (let i = 0; i < height; i++) {
    const { a, r, gray, depth, x } = await read(i + top)
    if (gray)
      check(
        gray.channels >= 3 === !!rgb && (!rgb || (imageWhite(gray) ?? colorHigh) === colorHigh),
        '图像格式发生变化，请分段导出',
      )
    const first = r.row * ds.cols + left,
      texture = a.row * ds.cols + left
    for (let j = 0; j < width; j++) {
      const k = first + j
      let u = NaN,
        v = NaN,
        z = NaN
      if (depth && validAt(depth, x, k, settings, ds)) {
        u = (x ? channelAt(x, k) : (axisX(depth, k, left + j) ?? source.box.left + j)) * axes.x
        v = (depth.worldY?.[k] ?? source.box.top + i) * axes.y
        z = channelAt(depth, k) * axes.z
        check(Number.isFinite(u) && Number.isFinite(v) && Number.isFinite(z), '坐标换算超出数值范围')
        accepted++
      }
      buffer.setFloat64(pos, u, true)
      buffer.setFloat64(pos + 8, v, true)
      buffer.setFloat64(pos + 16, z, true)
      if (image) {
        const id = texture + j,
          visible = gray && !imageFlag(gray, id)
        if (rgb) {
          if (visible) {
            const at = id * gray.channels,
              data = gray.data
            buffer.setUint32(
              pos + 24,
              (byte(data[at]) << 16) | (byte(data[at + 1]) << 8) | byte(data[at + 2]),
              true,
            )
            buffer.setUint32(pos + 28, 1, true)
          }
        } else buffer.setFloat64(pos + 24, visible ? channelAt(gray, id) : NaN, true)
      }
      pos += stride
      written++
      if (pos === buffer.byteLength) {
        chunks.push(new Blob([buffer.buffer]))
        if (written < count) buffer = block(written)
        pos = 0
      }
    }
    if ((i & 15) === 15 || width > 32768) await tick((i + 1) / height)
  }
  check(accepted, '当前选区没有有效三维点')
  await tick(1, true)
  return new Blob(chunks, { type: 'application/octet-stream' })
}

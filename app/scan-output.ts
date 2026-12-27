import type { Engine } from './data.ts'
import { original, sourceMap } from './cut.ts'
import { imageFlag, sourceRows } from './source-rows.ts'
import { axisX, channelAt, rejectionAt } from './raster.ts'
import { checkedBox, pace, type Progress } from './window.ts'
import { checkedSettings } from './scale.ts'
import { check, rejection, type Dataset, type Bounds } from './model.ts'
import { row, csvBlob } from './csv.ts'
import type { ExtractJob } from './extract.ts'

const cellLimit = 1_000_000
export function canScanCSV(ds: Dataset, box: Bounds) {
  return (
    ds.kind !== 'points' &&
    ds.kind !== 'profile' &&
    !ds.pathScale &&
    !ds.defaults.image?.rgb &&
    (box.right - box.left) * (box.bottom - box.top) <= cellLimit
  )
}

/** Interchange for scalar cameras and height sensors. Keep the original
 * readout next to its rejection flags, even when a filter hides the point. */
export async function scanCSV(engine: Engine, job: ExtractJob, progress?: Progress) {
  const ds = engine.active
  const box = checkedBox(ds, job.box, cellLimit)
  check(canScanCSV(ds, box), '扫描表需要灰度或高度网格')
  const settings = { ...ds.defaults, ...checkedSettings(job.settings, ds) }
  const { top, bottom, left, right } = box
  const source = sourceMap(ds, box, settings.offset)
  const { image, height } = ds.defaults
  const withX = ds.axis || ds.paired
  const time = ds.embedded
  const head = ['scan_line', 'column', 'source_line', 'source_column']
  if (image) head.push('gray_frame', 'gray_row', 'gray', 'gray_flags')
  if (height) {
    head.push('height_frame', 'height_row')
    if (withX) head.push('x')
    if (ds.coordinates) head.push('y')
    head.push('z', 'height_flags')
  }
  if (time?.clock) head.push(time.us ? 'timestamp_us' : 'time_ticks')
  if (time?.encoder) head.push('encoder')
  if (time?.counter) head.push('device_line')
  const chunks: BlobPart[] = []
  let buffer = row(head),
    bytes = 3
  function flush() {
    bytes += buffer.length
    check(bytes <= 128 * 1024 * 1024, '扫描表超过 128 MiB，请缩小选区')
    chunks.push(new Blob([buffer]))
    buffer = ''
  }
  const tick = pace(progress)
  const read = sourceRows(engine, settings.offset)
  await tick(0, true)
  for (let line = top; line < bottom; line++) {
    const i = line - top
    const { a, r, gray, depth, x } = await read(line)
    check(!gray || gray.channels < 3, '图像格式发生变化，请分段导出')
    const motion = ds.cut?.motion
    const index = motion ? line : i,
      map = motion ? ds.cut! : source
    const from = motion ? motion.line[index] : source.box.top + i
    const photo = original(map, index),
      laser = original(map, index, true)
    const m = gray?.acquisition ?? depth?.acquisition
    const t = gray?.acquisition ? a.row : r.row
    const stamps = []
    if (time?.clock) stamps.push(m?.clock?.[t])
    if (time?.encoder) stamps.push(m?.encoder?.[t])
    if (time?.counter) stamps.push(m?.counter?.[t])
    check(
      stamps.every(v => !Number.isFinite(v) || Number.isSafeInteger(v)),
      '扫描表时序字段须为安全整数',
    )
    for (let c = left; c < right; c++) {
      const j = c - left
      const values = [i, j, from, source.box.left + j]
      if (image) {
        const at = a.row * ds.cols + c
        values.push(
          photo.frame,
          photo.row,
          gray ? gray.data[at * gray.channels] : NaN,
          gray ? imageFlag(gray, at) : rejection.absent,
        )
      }
      if (height) {
        const k = r.row * ds.cols + c
        values.push(laser.frame, laser.row)
        if (withX) values.push(x ? channelAt(x, k) : depth ? (axisX(depth, k, c) ?? NaN) : NaN)
        if (ds.coordinates) values.push(depth?.worldY?.[k] ?? NaN)
        values.push(
          depth?.data[k] ?? NaN,
          depth ? rejectionAt(depth, x, k, settings, ds) : rejection.absent,
        )
      }
      buffer += row(stamps.length ? [...values, ...stamps] : values)
      if (buffer.length >= 512 * 1024) {
        flush()
        await tick((i + (j + 1) / (right - left)) / (bottom - top))
      }
    }
    if ((i & 63) === 63) await tick((i + 1) / (bottom - top))
  }
  if (buffer) flush()
  await tick(1, true)
  return csvBlob(chunks)
}

import { check, mono, shape, MAX_FILE, type Scalar, type Raster } from './model.ts'
import { numeric } from './numeric.ts'
import { lineKeys, lineFields, readLineFields, type LineFields } from './raw-fields.ts'
import type { RecordFile, Slot } from './catalog.ts'
import { packed, isPacked, packedWidth, unpackLines, type Packing } from './packing.ts'

export const RAW = /^(raw|bin|r16|f32)$/i
export interface Layout {
  cols: number
  format: 'u1' | 'i1' | 'u2' | 'i2' | 'u4' | 'i4' | 'f4' | 'f8' | Packing
  little: boolean
  skip: number
  stride: number
  /** Byte offset of pixel 0 relative to each row, including packed rows. */
  prefix?: number
  fields?: LineFields
  mode: Scalar
}
export function sameRaw(a: Layout, b: Layout) {
  return (
    a.cols === b.cols &&
    a.mode === b.mode &&
    a.format === b.format &&
    a.little === b.little &&
    a.skip === b.skip &&
    a.stride === b.stride &&
    (a.prefix ?? 0) === (b.prefix ?? 0) &&
    a.fields?.us === b.fields?.us &&
    a.fields?.little === b.fields?.little &&
    lineKeys.every(
      k => a.fields?.[k]?.at === b.fields?.[k]?.at && a.fields?.[k]?.type === b.fields?.[k]?.type,
    )
  )
}
export function checkedLayout(size: number, raw: Layout) {
  check(raw && typeof raw === 'object', '缺少 RAW 布局')
  const { cols, mode, format, little, skip, stride } = raw
  check(typeof little === 'boolean' && (mode === 'image' || mode === 'height'), 'RAW 布局无效')
  const q: Layout = { cols, mode, format, little, skip, stride }
  const { lineBytes, step } = dimensions(size, raw)
  if (raw.prefix) q.prefix = raw.prefix
  if (raw.fields) q.fields = lineFields(raw.fields, raw.prefix ?? 0, lineBytes, step)
  return q
}
export function dimensions(size: number, layout: Layout) {
  const { cols, format, skip, stride, prefix = 0 } = layout
  check(
    typeof format === 'string' &&
      (isPacked(format) || ['u1', 'i1', 'u2', 'u4', 'i2', 'i4', 'f4', 'f8'].includes(format)),
    '请选择数值类型',
  )
  check(!isPacked(format) || layout.little === true, '打包数据按格式定义读取，请取消字节交换')
  check(Number.isSafeInteger(cols) && cols > 0 && cols <= 1_000_000, '列数应在 1 到 100 万之间')
  check(Number.isSafeInteger(prefix) && prefix >= 0, '行前缀字节数无效')
  const lineBytes = isPacked(format) ? packedWidth(cols, format) : cols * Number(format[1]),
    minimum = prefix + lineBytes,
    step = stride || minimum
  check(
    Number.isSafeInteger(stride) && step >= minimum && step <= 16 * 1024 * 1024,
    '行字节数不能小于 ' + minimum + ' 或超过 16 MiB',
  )
  if (layout.fields !== undefined) lineFields(layout.fields, prefix, lineBytes, step)
  check(Number.isSafeInteger(skip) && skip >= 0 && skip < size, '文件头长度超出文件大小')
  const bytes = size - skip
  check(bytes % step === 0, '文件长度与当前行宽不符，余 ' + (bytes % step) + ' 字节')
  const rows = bytes / step
  check(rows >= 1 && rows <= 2_147_483_647, '行数超出可用范围')
  return { cols, rows, lineBytes, step }
}
export function rawRaster(bytes: ArrayBuffer, layout: Layout): Raster {
  const { cols, rows, lineBytes, step } = dimensions(bytes.byteLength, layout)
  shape(cols, rows)
  const { format, skip, little, mode, prefix = 0, fields } = layout
  const start = skip + prefix
  const metadata = fields
    ? { acquisition: readLineFields(bytes, skip, step, rows, fields), clockUs: fields.us }
    : undefined
  if (isPacked(format)) {
    const decoded = unpackLines(new Uint8Array(bytes), format, cols, rows, start, step)
    return {
      ...mono(decoded, cols, rows, 'RAW · ' + packed[format], mode),
      ...metadata,
      white: 2 ** Number(format.slice(1)) - 1,
    }
  }
  let src = bytes,
    at = start
  if (step !== lineBytes) {
    const compact = new Uint8Array(lineBytes * rows),
      data = new Uint8Array(bytes)
    for (let i = 0; i < rows; i++) {
      const off = start + i * step
      compact.set(data.subarray(off, off + lineBytes), i * lineBytes)
    }
    src = compact.buffer
    at = 0
  }
  const v = numeric(src, at, rows * cols, format, little)
  return { ...mono(v, cols, rows, 'RAW · ' + format.toUpperCase(), mode), ...metadata }
}
/** Split a long raw recording using File.slice, not a full-file copy. No synthetic samples are added. */
export function streamSlots(
  file: RecordFile,
  layout: Layout,
): { slots: Slot[]; lines: number; layout: Layout } | undefined {
  const { rows, step, cols } = dimensions(file.size, layout)
  const chunk = Math.min(1000000, Math.max(1, Math.floor((16 * 1024 * 1024) / Math.max(step, cols * 4))))
  if (rows <= chunk && file.size <= MAX_FILE) return
  if (!file.slice) {
    check(file.size <= MAX_FILE, '请先解压超大 RAW 文件')
    return
  }
  check(Math.ceil(rows / chunk) <= 30000, '采集过长，请分段打开')
  const slots: Slot[] = []
  for (let y = 0; y < rows; y += chunk) {
    const offset = layout.skip + y * step
    const size = Math.min(chunk, rows - y) * step
    const i = slots.length
    const part = { path: file.path, key: -i - 1, size, read: () => file.slice!(offset, offset + size) }
    slots.push({ number: i + 1, image: part })
  }
  return { slots, lines: rows, layout: { ...layout, skip: 0 } }
}

export interface RawPreview {
  width: number
  height: number
  values: Float64Array
  start: number
}
const previewLimit = 4 * 1024 * 1024
export function previewRows(rows: number, cols: number, step: number) {
  return Math.min(96, rows, Math.max(1, Math.floor(previewLimit / Math.max(step, cols * 2))))
}

// Read complete central lines so the preview and final import share exactly the
// same decoder. A compressed archive entry may not support independent slices.
export async function previewRaw(file: RecordFile, layout: Layout): Promise<RawPreview | undefined> {
  const { cols, rows, step } = dimensions(file.size, layout)
  if (!file.slice && file.size > previewLimit) return
  const height = previewRows(rows, cols, step)
  const start = Math.floor((rows - height) / 2),
    from = layout.skip + start * step,
    to = from + height * step
  const data = file.slice ? await file.slice(from, to) : (await file.read()).slice(from, to)
  check(data.byteLength === height * step, '预览读取不完整')
  const r = rawRaster(data, { ...layout, skip: 0 })
  const width = Math.min(512, cols),
    values = new Float64Array(width * height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      values[i++] = r.data[y * cols + Math.floor(((x + 0.5) * cols) / width)]
    }
  return { width, height, values, start }
}

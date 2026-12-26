import { check, mono, shape, MAX_FILE, type Scalar, type Raster } from './model.ts'
import { numeric } from './numeric.ts'
import type { RecordFile, Slot } from './catalog.ts'

export const RAW = /^(raw|bin|r16|f32)$/i
export interface Layout {
  cols: number
  format: 'u1' | 'u2' | 'i2' | 'u4' | 'f4' | 'f8'
  little: boolean
  skip: number
  stride: number
  mode: Scalar
}
export function checkedLayout(size: number, raw: Layout) {
  check(raw && typeof raw === 'object', '缺少 RAW 布局')
  const { cols, mode, format, little, skip, stride } = raw
  check(typeof little === 'boolean' && (mode === 'image' || mode === 'height'), 'RAW 布局无效')
  const q = { cols, mode, format, little, skip, stride }
  dimensions(size, q)
  return q
}
export function dimensions(size: number, layout: Layout) {
  const { cols, format, skip, stride } = layout
  check(['u1', 'u2', 'u4', 'i2', 'f4', 'f8'].includes(format), '请选择数值类型')
  check(Number.isSafeInteger(cols) && cols > 0 && cols <= 1_000_000, '列数应在 1 到 100 万之间')
  const lineBytes = cols * Number(format[1]),
    step = stride || lineBytes
  check(
    Number.isSafeInteger(stride) && step >= lineBytes && step <= 16 * 1024 * 1024,
    '行字节数不能小于 ' + lineBytes + ' 或超过 16 MiB',
  )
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
  const { format, skip, little, mode } = layout
  let src = bytes,
    at = skip
  if (step !== lineBytes) {
    const compact = new Uint8Array(lineBytes * rows),
      data = new Uint8Array(bytes)
    for (let i = 0; i < rows; i++) {
      const off = skip + i * step
      compact.set(data.subarray(off, off + lineBytes), i * lineBytes)
    }
    src = compact.buffer
    at = 0
  }
  const v = numeric(src, at, rows * cols, format, little)
  return mono(v, cols, rows, 'RAW · ' + format.toUpperCase(), mode)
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

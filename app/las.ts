import { check, MAX_POINTS } from './model.ts'
import { PointWriter } from './points.ts'

// ASPRS LAS 1.4-R15, public header and point records (sections 2.4 & 2.6).
// https://www.asprs.org/wp-content/uploads/2021/04/LAS_latest.pdf
const pointSize = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67]
const colorByte = [0, 0, 20, 28, 0, 28, 0, 30, 30, 0, 30]
export function lasHeader(data: ArrayBuffer, length = data.byteLength) {
  const view = new DataView(data)
  check(data.byteLength >= 227 && view.getUint32(0) === 0x4c415346, 'LAS 文件头无效')
  const u16 = (i: number) => view.getUint16(i, true)
  const u32 = (i: number) => view.getUint32(i, true)
  const f64 = (i: number) => view.getFloat64(i, true)
  const minor = view.getUint8(25)
  check(view.getUint8(24) === 1 && minor >= 2 && minor <= 4, '仅支持 LAS 1.2 至 1.4')
  const header = u16(94),
    start = u32(96),
    code = view.getUint8(104),
    format = code & 63,
    size = u16(105)
  check(
    header >= (minor === 4 ? 375 : minor === 3 ? 235 : 227) &&
      start >= header &&
      start <= length &&
      data.byteLength >= Math.min(header, 375),
    'LAS 文件头长度或点数据偏移有误',
  )
  const compressed = !!(code & 0x80)
  check(!(code & 0x40), '不支持此 LAS 压缩标记')
  check(
    format <= (minor === 4 ? 10 : minor === 3 ? 5 : 3) && size >= pointSize[format],
    'LAS 点格式或记录长度不符',
  )
  const legacy = u32(107),
    count = minor === 4 ? Number(view.getBigUint64(247, true)) : legacy
  check(count > 0 && Number.isSafeInteger(count), 'LAS 点数无效')
  check(!legacy || legacy === count, 'LAS 两处点数不一致')
  if (!compressed) check(start + size * count <= length, 'LAS 点记录已截断')
  const sx = f64(131),
    sy = f64(139),
    sz = f64(147)
  const ox = f64(155),
    oy = f64(163),
    oz = f64(171)
  check(
    [sx, sy, sz, ox, oy, oz].every(Number.isFinite) && sx !== 0 && sy !== 0 && sz !== 0,
    'LAS 比例或偏移无效',
  )
  return { minor, header, start, size, format, count, compressed, sx, sy, sz, ox, oy, oz }
}
export type LasHeader = ReturnType<typeof lasHeader>

// All paths, including LASzip WASM, use one coordinate and colour conversion.
export function recordStream(h: LasHeader, count: number) {
  const { minor, format, size, sx, sy, sz, ox, oy, oz, compressed } = h
  const colors = colorByte[format]
  const intensity = new Uint16Array(count)
  const out = new PointWriter((compressed ? 'LAZ' : 'LAS') + ' 1.' + minor + ' · ' + format, count)
  return {
    push(view: DataView) {
      const u16 = (i: number) => view.getUint16(i, true)
      check(view.byteLength % size === 0, 'LAS 点记录已截断')
      for (let p = 0; p < view.byteLength; p += size) {
        const x = view.getInt32(p, true) * sx + ox
        const y = view.getInt32(p + 4, true) * sy + oy
        const z = view.getInt32(p + 8, true) * sz + oz
        const slot = colors
          ? out.add(x, y, z, u16(p + colors) / 257, u16(p + colors + 2) / 257, u16(p + colors + 4) / 257)
          : out.add(x, y, z)
        if (slot >= 0) intensity[slot] = u16(p + 12)
      }
    },
    finish() {
      const result = out.finish()
      check(!result.rejected && result.total === count, 'LAS 有效点数与文件头不符')
      result.intensity = intensity
      return result
    },
  }
}

export function las(data: ArrayBuffer, h = lasHeader(data)) {
  check(!h.compressed, '请使用 LAZ 压缩点云解码')
  check(h.count <= MAX_POINTS, '大于 600 万点的 LAS 请解压后单独打开')
  const out = recordStream(h, h.count)
  out.push(new DataView(data, h.start, h.count * h.size))
  return out.finish()
}

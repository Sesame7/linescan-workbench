import type { RecordFile } from './catalog.ts'
import { check, MAX_FILE, MAX_SAMPLES } from './model.ts'

export type Reader = (from: number, to: number) => Promise<ArrayBuffer>
export interface Page {
  at: number
  end: number
  width: number
  height: number
  bits: number
  type: number
  channels: number
  photo: number
  compression: number
  predictor: number
  tiled: boolean
  rows: number
  positions: number[]
  sizes: number[]
  stride: number
}
export interface Directory {
  read: Reader
  big: boolean
  le: boolean
  pages: Page[]
  file: RecordFile
}
const widths = new Map([
  [1, 1],
  [3, 2],
  [4, 4],
  [16, 8],
])
const known = new Set([
  256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 322, 323, 324, 325, 339,
])
const budget = 32 * 1024 * 1024

// Parse only the main IFD chain. No EXIF, thumbnails from SubIFDs, private
// pointers or samples are followed. All offsets must be exact JS integers.
export async function directory(file: RecordFile): Promise<Directory> {
  const { size } = file
  const data = file.slice ? undefined : await file.read()
  const read: Reader = async (from, to) => {
    check(
      Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to >= from && to <= size,
      'TIFF 文件区间无效',
    )
    const result = data ? data.slice(from, to) : await file.slice!(from, to)
    check(result.byteLength === to - from, 'TIFF 文件不完整')
    return result
  }
  let block = new ArrayBuffer(0),
    start = 0,
    total = 0,
    strips = 0
  const view = async (at: number, count: number) => {
    total += count
    check(total <= budget, 'TIFF 目录过大')
    check(Number.isSafeInteger(at) && at >= 0 && at + count <= size, 'TIFF 目录不完整')
    if (at < start || at + count > start + block.byteLength) {
      start = at
      block = await read(at, Math.min(size, at + Math.max(16384, count)))
    }
    return new DataView(block, at - start, count)
  }
  const header = await view(0, Math.min(size, 16))
  check(size >= 8, 'TIFF 文件头不完整')
  const le = header.getUint16(0) === 0x4949
  check(le || header.getUint16(0) === 0x4d4d, 'TIFF 字节序无效')
  const version = header.getUint16(2, le),
    big = version === 43
  check(version === 42 || big, '无法识别 TIFF 版本')
  if (big)
    check(
      size >= 16 && header.getUint16(4, le) === 8 && header.getUint16(6, le) === 0,
      'BigTIFF 头不完整或偏移格式不符',
    )
  const field = big ? 8 : 4,
    num = big ? 8 : 2,
    item = big ? 20 : 12
  const uint = (v: DataView, k: number, n = field) => {
    if (n === 1) return v.getUint8(k)
    if (n === 2) return v.getUint16(k, le)
    if (n === 4) return v.getUint32(k, le)
    const value = Number(v.getBigUint64(k, le))
    check(Number.isSafeInteger(value), 'BigTIFF 数值超出可用范围')
    return value
  }
  const seen = new Set<number>(),
    pages: Page[] = []
  let at = uint(header, field)
  while (at) {
    check(!seen.has(at) && at >= field * 2, 'TIFF 目录循环或偏移无效')
    check(pages.length < 30000, 'TIFF 页数过多')
    seen.add(at)
    const count = uint(await view(at, num), 0, num)
    check(count > 0 && count <= 4096, 'TIFF 标签数量无效')
    const ifd = await view(at + num, item * count + field)
    const tags = new Map<number, number[]>()
    for (let i = 0; i < count; i++) {
      const k = i * item,
        tag = uint(ifd, k, 2)
      if (!known.has(tag)) continue
      check(!tags.has(tag), 'TIFF 标签重复')
      const length = uint(ifd, k + 4),
        w = widths.get(uint(ifd, k + 2, 2))
      const vector = tag === 273 || tag === 279 || tag === 324 || tag === 325
      check(w && length > 0 && length <= (vector ? 1000000 : 4), 'TIFF 标签格式无效')
      const pos = k + 4 + field,
        bytes = length * w
      const inline = bytes <= field
      const v = inline ? ifd : await view(uint(ifd, pos), bytes)
      tags.set(
        tag,
        Array.from({ length }, (_, j) => uint(v, (inline ? pos : 0) + j * w, w)),
      )
    }
    const val = (tag: number, fallback = 0) => {
      const a = tags.get(tag)
      if (!a) return fallback
      check(
        a.every(n => n === a[0]),
        'TIFF 各通道编码不一致',
      )
      return a[0]
    }
    const width = val(256),
      height = val(257),
      bits = val(258, 1),
      type = val(339, 1),
      photo = val(262, -1)
    const channels = val(277, 1),
      compression = val(259, 1),
      predictor = val(317, 1)
    check(width > 0 && width <= 1_000_000 && height > 0 && height <= 2_147_483_647, 'TIFF 图像尺寸无效')
    check(
      [0, 1, 2].includes(photo) &&
        channels >= 1 &&
        channels <= 4 &&
        (photo !== 2 || channels >= 3) &&
        val(284, 1) === 1,
      '不支持此 TIFF 光度或通道排列',
    )
    check(val(274, 1) === 1 && val(266, 1) === 1, '请先将 TIFF 方向与位序转为标准排列')
    check(
      ([1, 2].includes(type) && [8, 16, 32].includes(bits)) ||
        (type === 1 && [1, 10, 12, 14].includes(bits)) ||
        (type === 3 && [32, 64].includes(bits)),
      '不支持此 TIFF 数值类型',
    )
    const tiled = tags.has(324) || tags.has(322)
    const stride = Math.ceil((width * channels * bits) / 8),
      rows = val(278, height)
    const positions = tags.get(273) ?? [],
      sizes = tags.get(279) ?? []
    if (!tiled) {
      strips += positions.length
      check(
        strips <= 1_000_000 &&
          rows >= 1 &&
          positions.length === Math.ceil(height / rows) &&
          sizes.length === positions.length,
        'TIFF 条带数量或行数无效',
      )
      for (let i = 0; i < positions.length; i++) {
        const bytes = Math.min(height - i * rows, rows) * stride
        check(
          positions[i] >= field * 2 &&
            sizes[i] > 0 &&
            positions[i] + sizes[i] <= size &&
            (compression === 1
              ? sizes[i] >= bytes
              : sizes[i] <= 64 * 1024 * 1024 && bytes <= 64 * 1024 * 1024),
          'TIFF 条带不完整或压缩条带过大',
        )
      }
    }
    const first = pages[0]
    if (first)
      check(
        width === first.width &&
          height === first.height &&
          bits === first.bits &&
          type === first.type &&
          channels === first.channels &&
          photo === first.photo,
        'TIFF 各页尺寸或像素格式不同，请拆页打开',
      )
    const end = at + num + item * count
    pages.push({
      at,
      end,
      width,
      height,
      bits,
      type,
      photo,
      channels,
      compression,
      predictor,
      tiled,
      stride,
      rows,
      positions,
      sizes,
    })
    at = uint(ifd, item * count)
  }
  check(pages.length > 0, 'TIFF 缺少图像目录')
  const p = pages[0]
  if (pages.length > 1)
    check(
      p.height <= 1e6 &&
        p.width * p.height * p.channels <= MAX_SAMPLES &&
        p.stride * p.height <= MAX_FILE &&
        p.height * pages.length <= 2147483647,
      'TIFF 多页采集过大，请分段打开',
    )
  return { read, big, le, pages, file }
}

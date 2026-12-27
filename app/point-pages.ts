import { check, type Points } from './model.ts'

export const pageBytes = 64 * 1024 * 1024
export const pageRecords = (stride: number) => Math.min(2_000_000, Math.floor(pageBytes / stride))

/** Split on whole records. The header is shared, only the selected range is read. */
export function fixedPages(
  file: Blob,
  start: number,
  total: number,
  stride: number,
  decode: (data: ArrayBuffer, count: number, first: number) => Points,
) {
  check(
    Number.isSafeInteger(total) &&
      total > 0 &&
      Number.isSafeInteger(stride) &&
      stride > 0 &&
      stride <= pageBytes,
    '点属性表异常',
  )
  check(total <= Math.floor((file.size - start) / stride), '二进制点云已截断')
  const block = pageRecords(stride)
  check(total <= block * 4096, '点云分段过多，请先拆分文件')
  return Array.from({ length: Math.ceil(total / block) }, (_, i) => {
    const first = i * block,
      count = Math.min(total - first, block),
      size = count * stride
    const pos = start + first * stride
    const read = () => file.slice(pos, pos + size).arrayBuffer()
    const unpack = async () => {
      const data = await read()
      check(data.byteLength === size, '二进制点云已截断')
      const points = decode(data, count, first)
      points.pointOffset = first
      return points
    }
    return { first, count, total, size, read, unpack }
  })
}

import { check, type Points } from './model.ts'

export const pageBytes = 64 * 1024 * 1024
export const pageRecords = (stride: number) => Math.min(2_000_000, Math.floor(pageBytes / stride))
type Decode = (data: ArrayBuffer, count: number) => Points
interface Range {
  pos: number
  size: number
  first: number
  count: number
}
const tooMany = '点云分段过多，请先拆分文件'
const truncated = '点记录已截断或数量不符'
function page(file: Blob, r: Range, total: number, decode: Decode) {
  const { pos, size, first, count } = r
  const read = () => file.slice(pos, pos + size).arrayBuffer()
  const unpack = async () => {
    const data = await read()
    check(data.byteLength === size, truncated)
    const points = decode(data, count)
    check(points.total === count, truncated)
    points.pointOffset = first
    return points
  }
  return { first, count, total, size, read, unpack }
}

/** Split on whole records. The header is shared, only the selected range is read. */
export function fixedPages(file: Blob, start: number, total: number, stride: number, decode: Decode) {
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
  check(total <= block * 4096, tooMany)
  return Array.from({ length: Math.ceil(total / block) }, (_, i) => {
    const first = i * block,
      count = Math.min(total - first, block)
    return page(file, { first, count, size: count * stride, pos: start + first * stride }, total, decode)
  })
}

interface Lines {
  start: number
  declared?: number
  /** Number of non-comment header rows. Tables also recognize % and // comments. */
  tableSkip?: number
  tail?: boolean
}

/** Index line boundaries with bounded memory. Keep byte offsets, never UTF-16
 * character positions. A split CRLF has the same effect as two line ends. */
export async function textPages(file: Blob, layout: Lines, decode: Decode) {
  const { start, declared, tail } = layout,
    table = layout.tableSkip !== undefined
  if (declared !== undefined) check(Number.isSafeInteger(declared) && declared > 0, truncated)
  const ranges: Range[] = []
  let row = start,
    head = 0,
    second = 0,
    skip = layout.tableSkip ?? 0,
    total = 0
  const max = 32 * 1024 * 1024,
    chunk = 4 * 1024 * 1024
  function finish(end: number) {
    if (!head || head === 35 || (table && (head === 37 || (head === 47 && second === 47)))) return
    if (skip) {
      skip--
      return
    }
    let p = ranges.at(-1)
    if (!p || p.count >= 500000 || end - p.pos > max) {
      check(end - row <= max, '点云文本单行超过 32 MiB')
      check(ranges.length < 4096, tooMany)
      p = { pos: row, size: 0, first: total, count: 0 }
      ranges.push(p)
    }
    p.count++
    p.size = end - p.pos
    total++
  }
  scan: for (let a = start; a < file.size; a += chunk) {
    const end = Math.min(a + chunk, file.size)
    const bytes = new Uint8Array(await file.slice(a, end).arrayBuffer())
    check(bytes.length === end - a, truncated)
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i]
      if (c === 10 || c === 13) {
        finish(a + i)
        if (tail && total === declared) {
          row = file.size
          break scan
        }
        row = a + i + 1
        head = second = 0
      } else if (!head) {
        if (c > 32) head = c
        else if (c === 0) throw Error('该文件并非 UTF-8 数值文本')
      } else if (!second) second = c
    }
  }
  if (row < file.size) finish(file.size)
  check(total > 0 && !skip && (declared === undefined || total === declared), truncated)
  return ranges.map(r => page(file, r, total, decode))
}

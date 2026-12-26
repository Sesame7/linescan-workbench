/// <reference types="emscripten" />
import { createLazPerf, type LazPerf } from 'laz-perf'
import { decodeChunkTable, lazPerfBackend } from '@qgustavor/las-reader/laz'
import { check, MAX_POINTS, MAX_FILE } from './model.ts'
import { recordStream, lasHeader, type LasHeader } from './las.ts'

// The release embeds both the worker build of laz-perf and its WASM binary.
// Source-mode Node.js uses the package's colocated binary.
declare const __LAZ_WASM__: string
let decoder: Promise<LazPerf> | undefined
function runtime() {
  if (typeof __LAZ_WASM__ === 'undefined') return createLazPerf()
  const binary = atob(__LAZ_WASM__)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return createLazPerf({ wasmBinary: bytes.buffer })
}

// Verify the LASzip record and chunk-table bounds before handing a buffer to WASM.
// Only point formats with working pointwise / layered chunk decoders are enabled.
const error = 'LAZ 压缩信息无效或文件已截断'
function checkZip(data: ArrayBuffer, h: LasHeader) {
  const { format, header, start, size } = h
  check(format <= 3 || (format >= 6 && format <= 8), '暂不支持带波形的 LAZ，请先转换为 LAS')
  check(size <= 4096, 'LAZ 点记录过大，请先转换为 LAS')
  const v = new DataView(data)
  const u16 = (i: number) => v.getUint16(i, true),
    u32 = (i: number) => v.getUint32(i, true)
  const n = u32(100)
  check(n > 0 && n <= Math.min(65535, (start - header) / 54) && start + 8 <= data.byteLength, error)
  let chunk = 0,
    p = header
  for (let k = 0; k < n; k++) {
    check(p + 54 <= start, error)
    const bytes = u16(p + 20),
      pos = p + 54
    check(pos + bytes <= start, error)
    if (
      u16(p + 18) === 22204 &&
      new TextDecoder().decode(new Uint8Array(data, p + 2, 14)) === 'laszip encoded'
    ) {
      check(!chunk && bytes >= 34, error)
      const version = format < 6 ? 2 : 3
      check(u16(pos) === version && u16(pos + 2) === 0, '不支持此 LAZ 压缩方式')
      const items = u16(pos + 32)
      check(items > 0 && items <= 16 && 34 + items * 6 === bytes, error)
      let sum = 0
      for (let i = 0; i < items; i++) {
        const item = pos + 34 + i * 6
        check(u16(item + 4) === version, '不支持此 LAZ 压缩版本')
        sum += u16(item + 2)
      }
      check(sum === size, error)
      chunk = u32(pos + 12) || 0xffffffff
    }
    p = pos + bytes
  }
  check(chunk > 0, error)
  return { chunk, table: Number(v.getBigInt64(start, true)) }
}

type Read = (start: number, end: number) => Promise<ArrayBuffer>
type Part = { start: number; size: number; count: number }
const limit = 64 * 1024 * 1024

// LAZ 1.4 R1 clause 11.6. Read the VLRs and the table, skip preceding points.
// Validate lengths and counts before letting a codec allocate buffers.
async function parts(h: LasHeader, length: number, read: Read) {
  check(h.start <= 16 * 1024 * 1024 && h.start + 16 + h.size <= length, error)
  const { chunk, table: offset } = checkZip(await read(0, h.start + 8), h)
  const variable = chunk === 0xffffffff
  const table =
    offset === -1 ? Number(new DataView(await read(length - 8, length)).getBigInt64(0, true)) : offset
  const end = offset === -1 ? length - 8 : length
  check(table >= h.start + 8 + h.size && table + 8 <= end, error)
  const head = new DataView(await read(table, table + 8))
  const blocks = head.getUint32(4, true)
  check(
    head.getUint32(0, true) === 0 &&
      blocks > 0 &&
      blocks <= Math.min(500000, h.count) &&
      blocks * h.size <= table - h.start &&
      (variable || Math.ceil(h.count / chunk) === blocks),
    error,
  )
  // A pair of coded 32-bit deltas per entry, allowing for model overhead and a trailing EVLR.
  const data = new Uint8Array(await read(table, Math.min(end, table + 64 + 32 * blocks)))
  let decoded: ReturnType<typeof decodeChunkTable>
  try {
    decoded = decodeChunkTable(data, { variableChunks: variable })
  } catch {
    throw Error(error)
  }
  const { sizes, counts } = decoded
  let remaining = h.count,
    pos = h.start + 8
  const list: Part[] = []
  for (const [i, size] of sizes.entries()) {
    const count = counts?.[i] ?? Math.min(chunk, remaining)
    check(count > 0 && count <= remaining && size >= h.size && pos + size <= table, error)
    check(
      size <= limit && count * h.size <= limit * 2 && count <= MAX_POINTS,
      'LAZ 的单块过大，请先转换为 LAS',
    )
    list.push({ start: pos, count, size })
    pos += size
    remaining -= count
  }
  check(remaining === 0 && pos === table, error)
  return list
}

async function decode(
  h: LasHeader,
  data: ArrayBuffer,
  list: Part[],
  count: number,
  offset = list[0].start,
) {
  const out = recordStream(h, count)
  if (!h.compressed) {
    out.push(new DataView(data))
    return out.finish()
  }
  try {
    const module = await (decoder ??= runtime())
    const codec = await lazPerfBackend({ module })
    try {
      for (const item of list) {
        const bytes = new Uint8Array(data, item.start - offset, item.size)
        const raw = codec.decodeChunk({
          bytes,
          pointFormat: h.format,
          recordLength: h.size,
          pointCount: item.count,
        })
        out.push(new DataView(raw.buffer, raw.byteOffset, raw.byteLength))
      }
    } finally {
      codec.close()
    }
  } catch {
    decoder = undefined
    throw Error('无法解码 LAZ，请检查文件或先转换为 LAS')
  }
  return out.finish()
}

export async function laz(data: ArrayBuffer, h: LasHeader) {
  check(h.count <= MAX_POINTS, '大于 600 万点的 LAZ 请解压外层 ZIP 后单独打开')
  const list = await parts(h, data.byteLength, async (a, b) => data.slice(a, b))
  return decode(h, data, list, h.count, 0)
}

/** Split only at record or compressed chunk boundaries. Adjacent ranges meet exactly. */
export async function lasPages(file: Blob, maybeCompressed: boolean) {
  if (!maybeCompressed && file.size <= 20 * MAX_POINTS) return
  const read: Read = (a, b) => file.slice(a, b).arrayBuffer()
  const h = lasHeader(await read(0, 375), file.size)
  if (h.count <= MAX_POINTS && file.size <= MAX_FILE) return
  const block = Math.min(2000000, Math.floor(limit / h.size))
  check(h.count <= block * 4096, 'LAS 分段过多，请先拆分文件')
  const list = h.compressed
    ? await parts(h, file.size, read)
    : Array.from({ length: Math.ceil(h.count / block) }, (_, index) => {
        const first = block * index,
          count = Math.min(block, h.count - first)
        return { start: h.start + first * h.size, count, size: count * h.size }
      })
  const pages = []
  let first = 0,
    i = 0
  while (i < list.length) {
    const begin = i,
      start = list[i].start
    let count = 0,
      size = 0
    do {
      count += list[i].count
      size += list[i++].size
    } while (i < list.length && count + list[i].count <= block && size + list[i].size <= limit)
    const group = list.slice(begin, i),
      pointOffset = first
    const load = () => read(start, start + size)
    pages.push({
      first,
      count,
      total: h.count,
      size,
      read: load,
      unpack: async () => {
        const data = await load()
        check(data.byteLength === size, 'LAS 点记录已截断')
        return { ...(await decode(h, data, group, count)), pointOffset }
      },
    })
    first += count
  }
  check(pages.length <= 4096, 'LAS 分段过多，请先拆分文件')
  return pages
}

import { inflateSync } from 'fflate'
import { MAX_FILE, check } from './model.ts'

export interface Source {
  path: string
  size: number
  read: () => Promise<ArrayBuffer>
  slice?: (start: number, end: number) => Promise<ArrayBuffer>
}
// Slicing by eight shortens the CRC dependency chain on full-size TIFF strips.
const byEight = Array.from({ length: 8 }, () => new Uint32Array(256))
for (let k = 0; k < 256; k++) {
  let t = k
  for (const a of byEight) {
    for (let i = 0; i < 8; i++) t = (t >>> 1) ^ (t & 1 ? 0xedb88320 : 0)
    a[k] = t
  }
}
export function crc32(data: Uint8Array) {
  const [a, b, c, d, e, f, g, h] = byEight
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let v = -1,
    i = 0
  for (; i + 8 <= data.length; i += 8) {
    const word = view.getUint32(i, true) ^ v
    v =
      h[word & 255] ^
      g[(word >>> 8) & 255] ^
      f[(word >>> 16) & 255] ^
      e[word >>> 24] ^
      d[data[i + 4]] ^
      c[data[i + 5]] ^
      b[data[i + 6]] ^
      a[data[i + 7]]
  }
  for (; i < data.length; i++) v = a[(v ^ data[i]) & 255] ^ (v >>> 8)
  return ~v >>> 0
}
const corrupt = 'ZIP 内文件校验失败'
async function inflate(packed: Blob, length: number) {
  let native: DecompressionStream | undefined
  if (length >= 65536 && typeof DecompressionStream !== 'undefined') {
    try {
      native = new DecompressionStream('deflate-raw')
    } catch {}
  }
  if (!native) {
    const bytes = new Uint8Array(await packed.arrayBuffer())
    const out = inflateSync(bytes, { out: new Uint8Array(length + 1) })
    check(out.length === length, corrupt)
    return out.slice()
  }
  // Bound the output before materializing the compressed member. An invalid
  // stream or length is terminal, never retry it with a more lenient reader.
  const data = new Uint8Array(length)
  const reader = packed.stream().pipeThrough(native).getReader()
  let offset = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      check(offset + value.byteLength <= length, corrupt)
      data.set(value, offset)
      offset += value.byteLength
    }
    check(offset === length, corrupt)
    return data
  } catch {
    await reader.cancel().catch(() => {})
    throw new Error(corrupt)
  } finally {
    reader.releaseLock()
  }
}
const fail = 'ZIP 目录不完整或已损坏'
async function part(file: Blob, offset: number, size: number) {
  check(offset >= 0 && size >= 0 && offset + size <= file.size, fail)
  const bytes = await file.slice(offset, offset + size).arrayBuffer()
  check(bytes.byteLength === size, fail)
  return new DataView(bytes)
}

const split = '请先合并分卷压缩包'
const max32 = 0xffffffff
function wide(bytes: DataView, pos: number) {
  check(pos + 8 <= bytes.byteLength, fail)
  const n = Number(bytes.getBigUint64(pos, true))
  check(Number.isSafeInteger(n), 'ZIP64 偏移量过大')
  return n
}
async function directory(file: Blob) {
  const len = Math.min(65557, file.size)
  const tail = await part(file, file.size - len, len)
  let end = len - 22
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 || end + 22 + tail.getUint16(end + 20, true) !== len)
  )
    end--
  check(end >= 0, fail)
  let boundary = file.size - len + end
  const disk = tail.getUint16(end + 4, true),
    first = tail.getUint16(end + 6, true)
  let local = tail.getUint16(end + 8, true),
    count = tail.getUint16(end + 10, true),
    size = tail.getUint32(end + 12, true),
    start = tail.getUint32(end + 16, true)
  check(!disk && !first, split)
  if (count === 65535 || local === 65535 || size === max32 || start === max32) {
    const locator = await part(file, boundary - 20, 20)
    check(locator.getUint32(0, true) === 0x07064b50, fail)
    check(locator.getUint32(4, true) === 0 && locator.getUint32(16, true) === 1, split)
    const pos = wide(locator, 8)
    const z = await part(file, pos, 56)
    const length = wide(z, 4)
    check(
      z.getUint32(0, true) === 0x06064b50 && length >= 44 && length === boundary - 20 - pos - 12,
      fail,
    )
    check(!z.getUint32(16, true) && !z.getUint32(20, true), split)
    const resolved = (n: number, offset: number, marker: number) => {
      const full = wide(z, offset)
      check(n === marker || n === full, fail)
      return full
    }
    local = resolved(local, 24, 65535)
    count = resolved(count, 32, 65535)
    size = resolved(size, 40, max32)
    start = resolved(start, 48, max32)
    boundary = pos
  }
  check(local === count, split)
  check(count <= 60000 && size <= 32 * 1024 * 1024, '请先解压超大目录')
  check(size >= count * 46 && start <= boundary - size, fail)
  return { count, size, start }
}

// ZIP64 fields are only present for the sentinel values in this entry.
// A large archive commonly needs a wide offset but no wide lengths.
function record(dir: DataView, p: number, extra: number, end: number) {
  let length = dir.getUint32(p + 24, true),
    packed = dir.getUint32(p + 20, true),
    header = dir.getUint32(p + 42, true),
    disk = dir.getUint16(p + 34, true)
  if (length === max32 || packed === max32 || header === max32 || disk === 65535) {
    let i = extra
    while (i + 4 <= end) {
      const id = dir.getUint16(i, true),
        next = i + 4 + dir.getUint16(i + 2, true)
      check(next <= end, fail)
      if (id === 1) {
        const info = new DataView(dir.buffer, dir.byteOffset + i + 4, next - i - 4)
        let offset = 0
        const read = (n: number) => {
          if (n !== max32) return n
          const result = wide(info, offset)
          offset += 8
          return result
        }
        length = read(length)
        packed = read(packed)
        header = read(header)
        if (disk === 65535) {
          check(offset + 4 <= info.byteLength, fail)
          disk = info.getUint32(offset, true)
        }
        check(!disk, split)
        return { length, packed, header }
      }
      i = next
    }
    throw Error(fail)
  }
  check(!disk, split)
  return { length, packed, header }
}
/** Read only the ZIP directory here. Payloads are inflated on demand and never written to disk. */
export async function zipIndex(file: Blob): Promise<Source[]> {
  const { count, size, start } = await directory(file)
  const dir = await part(file, start, size)
  const out: Source[] = []
  let ptr = 0
  for (let n = 0; n < count; n++) {
    check(ptr + 46 <= size && dir.getUint32(ptr, true) === 0x02014b50, fail)
    const flags = dir.getUint16(ptr + 8, true),
      method = dir.getUint16(ptr + 10, true)
    const crc = dir.getUint32(ptr + 16, true)
    const nameLen = dir.getUint16(ptr + 28, true),
      extraLen = dir.getUint16(ptr + 30, true),
      commentLen = dir.getUint16(ptr + 32, true)
    check(ptr + 46 + nameLen + extraLen + commentLen <= size, fail)
    const extra = ptr + 46 + nameLen
    const { length, packed, header } = record(dir, ptr, extra, extra + extraLen)
    check(header <= start - 30 && packed <= start - header - 30, fail)
    const name = new Uint8Array(dir.buffer, ptr + 46, nameLen)
    let path = new TextDecoder().decode(name)
    if (!(flags & 0x800) && path.includes('\uFFFD')) path = new TextDecoder('gb18030').decode(name)
    ptr += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/')) continue
    out.push({
      path,
      size: length,
      async read() {
        check((flags & 1) === 0, '请先解密压缩包')
        check(method === 0 || method === 8, '请先解压此 ZIP 压缩格式')
        check(length <= MAX_FILE && packed <= MAX_FILE + 1048576, '压缩包中单个文件超过 256 MiB')
        const h = await part(file, header, 30)
        check(!(h.getUint16(6, true) & 1), '请先解密压缩包')
        check(h.getUint32(0, true) === 0x04034b50 && h.getUint16(8, true) === method, fail)
        const at = header + 30 + h.getUint16(26, true) + h.getUint16(28, true)
        check(at + packed <= start, fail)
        check(method !== 0 || packed === length, corrupt)
        const source = file.slice(at, at + packed)
        const data =
          method === 0 ? new Uint8Array(await source.arrayBuffer()) : await inflate(source, length)
        check(data.length === length && crc32(data) === crc, corrupt)
        return data.buffer as ArrayBuffer
      },
    })
  }
  return out
}

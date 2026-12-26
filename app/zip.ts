import { inflateSync } from 'fflate'
import { MAX_FILE, check } from './model.ts'

export interface Source {
  path: string
  size: number
  read: () => Promise<ArrayBuffer>
  slice?: (start: number, end: number) => Promise<ArrayBuffer>
}
const table = Uint32Array.from({ length: 256 }, (_, k) => {
  let t = k
  for (let i = 0; i < 8; i++) t = (t >>> 1) ^ (t & 1 ? 0xedb88320 : 0)
  return t >>> 0
})
export function crc32(data: Uint8Array) {
  let val = -1
  for (let i = 0; i < data.length; i++) val = table[(val ^ data[i]) & 255] ^ (val >>> 8)
  return ~val >>> 0
}
const fail = 'ZIP 目录不完整或已损坏'
async function part(file: Blob, offset: number, size: number) {
  check(offset >= 0 && size >= 0 && offset + size <= file.size, fail)
  const bytes = await file.slice(offset, offset + size).arrayBuffer()
  check(bytes.byteLength === size, fail)
  return new DataView(bytes)
}

/** Read only the ZIP directory here. Payloads are inflated on demand and never written to disk. */
export async function zipIndex(file: Blob): Promise<Source[]> {
  const len = Math.min(65557, file.size)
  const tail = await part(file, file.size - len, len)
  let end = len - 22
  while (
    end >= 0 &&
    (tail.getUint32(end, true) !== 0x06054b50 || end + 22 + tail.getUint16(end + 20, true) !== len)
  )
    end--
  check(end >= 0, fail)
  const count = tail.getUint16(end + 10, true),
    size = tail.getUint32(end + 12, true),
    start = tail.getUint32(end + 16, true)
  check(
    !tail.getUint32(end + 4, true) && count < 65535 && size <= 32 * 1024 * 1024 && start !== 0xffffffff,
    '请先解压分卷、ZIP64 或超大压缩包',
  )
  const dir = await part(file, start, size)
  const out: Source[] = []
  let ptr = 0
  for (let n = 0; n < count; n++) {
    check(ptr + 46 <= size && dir.getUint32(ptr, true) === 0x02014b50, fail)
    const flags = dir.getUint16(ptr + 8, true),
      method = dir.getUint16(ptr + 10, true)
    const crc = dir.getUint32(ptr + 16, true),
      packed = dir.getUint32(ptr + 20, true),
      length = dir.getUint32(ptr + 24, true)
    const nameLen = dir.getUint16(ptr + 28, true),
      extraLen = dir.getUint16(ptr + 30, true),
      commentLen = dir.getUint16(ptr + 32, true)
    const header = dir.getUint32(ptr + 42, true)
    check(ptr + 46 + nameLen + extraLen + commentLen <= size, fail)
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
        check(h.getUint32(0, true) === 0x04034b50 && h.getUint16(8, true) === method, fail)
        const at = header + 30 + h.getUint16(26, true) + h.getUint16(28, true)
        check(at + packed <= start, fail)
        const raw = (await part(file, at, packed)).buffer as ArrayBuffer
        const data =
          method === 0
            ? new Uint8Array(raw)
            : inflateSync(new Uint8Array(raw), { out: new Uint8Array(length + 1) })
        check(data.length === length && crc32(data) === crc, 'ZIP 内文件校验失败')
        return method === 0 ? raw : data.slice().buffer
      },
    })
  }
  return out
}

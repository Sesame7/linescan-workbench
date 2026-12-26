import { unzlibSync } from 'fflate'
import { check, MAX_FILE, type Raster } from './model.ts'
import { numeric } from './numeric.ts'
import { unpackLines } from './packing.ts'
import type { Page, Directory } from './tiff-directory.ts'
import { decodeImage } from './images.ts'

const truncated = 'TIFF 压缩条带不完整'
function packbits(bytes: Uint8Array, n: number) {
  const data = new Uint8Array(n)
  let i = 0,
    k = 0
  while (i < bytes.length && k < n) {
    const run = bytes[i++]
    if (run === 128) continue
    if (run < 128) {
      check(i + run + 1 <= bytes.length && k + run + 1 <= n, truncated)
      data.set(bytes.subarray(i, i + run + 1), k)
      i += run + 1
      k += run + 1
    } else {
      const end = k + 257 - run
      check(i < bytes.length && end <= n, truncated)
      data.fill(bytes[i++], k, end)
      k = end
    }
  }
  check(k === n, truncated)
  return data
}

function deflate(bytes: Uint8Array, n: number) {
  const data = unzlibSync(bytes, { out: new Uint8Array(n + 1) })
  check(data.length === n && bytes.length >= 6, truncated)
  // fflate only decodes the ZLIB payload. Verify the Adler-32 trailer here.
  let a = 1,
    b = 0
  for (let i = 0; i < n; i++) {
    a += data[i]
    b += a
    if ((i & 4095) === 4095) {
      a %= 65521
      b %= 65521
    }
  }
  const expected = new DataView(bytes.buffer, bytes.byteOffset).getUint32(bytes.length - 4)
  check((b % 65521) * 65536 + (a % 65521) === expected, 'TIFF 压缩条带校验不符')
  return data
}

// Coalesce adjacent uncompressed strip spans without including skipped rows.
async function rowsOf(d: Directory, p: Page, start: number, stop: number) {
  const { stride, rows, positions, sizes, compression, height } = p
  const count = (stop - start) * stride
  let data: Uint8Array<ArrayBuffer> | undefined
  for (let i = Math.floor(start / rows); i * rows < stop; i++) {
    const source = positions[i],
      line = i * rows
    const from = Math.max(start, line),
      to = Math.min(stop, line + rows)
    const off = (from - start) * stride
    const first = (from - line) * stride
    if (compression === 1) {
      const begin = source + first
      let end = begin + (to - from) * stride
      while ((i + 1) * rows < stop && positions[i + 1] === end) {
        i++
        end += Math.min(rows, stop - i * rows) * stride
      }
      if (end - begin === count) return d.read(begin, end)
      data ??= new Uint8Array(count)
      data.set(new Uint8Array(await d.read(begin, end)), off)
    } else {
      const bytes = new Uint8Array(await d.read(source, source + sizes[i]))
      const n = Math.min(height - line, rows) * stride
      const block = compression === 32773 ? packbits(bytes, n) : deflate(bytes, n)
      data ??= new Uint8Array(count)
      data.set(block.subarray(first, first + (to - from) * stride), off)
    }
  }
  return data!.buffer
}

export function usesClassic(p: Page) {
  return p.tiled || p.bits === 1 || ![1, 8, 32946, 32773].includes(p.compression)
}
export async function readPage(d: Directory, p: Page, start = 0, stop = p.height): Promise<Raster> {
  const { width, bits, type, channels, photo } = p
  if (usesClassic(p)) {
    check(
      !d.big && d.file.size <= MAX_FILE && start === 0 && stop === p.height,
      '此 TIFF 压缩或分块方式无法按行读取',
    )
    // A private view of this page keeps the original bytes immutable. The
    // existing decoder handles tiled and LZW data in small classic TIFFs.
    const copy = await d.read(0, d.file.size),
      v = new DataView(copy)
    v.setUint32(4, p.at, d.le)
    v.setUint32(p.end, 0, d.le)
    return decodeImage(copy, 'tiff')
  }
  const packed = bits % 8 !== 0
  check(!packed || channels === 1, '仅支持单通道的打包 TIFF')
  check(p.predictor === 1 || (p.predictor === 2 && !packed && p.type !== 3), 'TIFF 差分编码不支持此类型')
  const data = await rowsOf(d, p, start, stop)
  const kind = ({ 1: 'u', 2: 'i', 3: 'f' } as Record<number, string>)[type] + bits / 8
  const height = stop - start
  const values = packed
    ? unpackLines(
        new Uint8Array(data),
        bits === 10 ? 'b10' : bits === 12 ? 'b12' : 'b14',
        width,
        height,
        0,
        p.stride,
      )
    : numeric(data, 0, width * height * channels, kind, d.le)
  if (p.predictor === 2) {
    const stride = width * channels
    for (let i = 0; i < values.length; i += stride)
      for (let k = i + channels; k < i + stride; k++) values[k] += values[k - channels]
  }
  return {
    kind: 'raster',
    data: values,
    width,
    height,
    channels,
    format: (d.big ? 'BigTIFF' : 'TIFF') + ' · ' + bits + (type === 3 ? 'F' : type === 2 ? 'S' : ''),
    mode: bits > 8 && channels === 1 ? 'height' : 'image',
    inverted: photo === 0,
  }
}

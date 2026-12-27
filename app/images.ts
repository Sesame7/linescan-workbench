import { decode as decodeTiff } from 'tiff'
import { convertIndexedToRgb, decode as decodePng } from 'fast-png'
import decodeJPEG from 'jpeg-js/lib/decoder.js'
import type { Raster, Samples } from './model.ts'
import { check, shape, mono } from './model.ts'
import { numeric, npy, portable } from './numeric.ts'

function tiff(data: ArrayBuffer): Raster {
  const v = new DataView(data)
  check(data.byteLength >= 8, 'TIFF 文件头不完整')
  const le = v.getUint16(0) === 0x4949
  check(
    (le || v.getUint16(0) === 0x4d4d) && v.getUint16(2, le) === 42,
    '需要常规 TIFF，暂不支持 BigTIFF',
  )
  const at = v.getUint32(4, le)
  check(at + 2 <= data.byteLength, 'TIFF 目录位置错误')
  const count = v.getUint16(at, le),
    end = at + 2 + 12 * count
  check(count > 0 && end + 4 <= data.byteLength, 'TIFF 目录不完整')
  const sizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4]
  for (let k = at + 2; k < end; k += 12) {
    const bytes = sizes[v.getUint16(k + 2, le)] * v.getUint32(k + 4, le)
    check(
      Number.isSafeInteger(bytes) &&
        bytes <= data.byteLength &&
        (bytes <= 4 || v.getUint32(k + 8, le) + bytes <= data.byteLength),
      'TIFF 标签异常',
    )
  }
  const [head] = decodeTiff(data, { pages: [0], ignoreImageData: true })
  const {
    width,
    height,
    samplesPerPixel: channels,
    bitsPerSample: bits,
    sampleFormat,
    compression,
  } = head
  shape(width, height, channels)
  check(
    channels >= 1 &&
      channels <= 4 &&
      (head.type === 0 || head.type === 1 || head.type === 2) &&
      head.planarConfiguration === 1,
    '不支持此 TIFF 颜色编码或通道排列',
  )
  check(!head.orientation || head.orientation === 1, '此 TIFF 含旋转标记，请先转为正向图像')
  const bytes = bits / 8,
    kind = ({ 1: 'u', 2: 'i', 3: 'f' } as Record<number, string>)[sampleFormat] + bytes
  check([1, 2, 3].includes(sampleFormat) && [1, 8, 16, 32, 64].includes(bits), '不支持此 TIFF 数值类型')
  check(width * height * channels * bytes <= 320 * 1024 * 1024, 'TIFF 解码尺寸过大')
  let values: Samples | undefined
  // Most line scanners write uncompressed, adjacent rows. Use direct typed views for these.
  if (!head.tiled && bits >= 8 && compression === 1 && head.predictor === 1) {
    const starts = head.stripOffsets,
      counts = head.stripByteCounts
    const stride = width * bytes * channels
    check(starts?.length === Math.ceil(height / head.rowsPerStrip), 'TIFF 缺少数据条带')
    let adjacent = true
    for (let j = 0; j < starts.length; j++) {
      const len = Math.min(height - j * head.rowsPerStrip, head.rowsPerStrip) * stride
      check(
        starts[j] + len <= data.byteLength && (!counts?.length || counts[j] >= len),
        'TIFF 条带不完整',
      )
      if (starts[j] !== starts[0] + j * head.rowsPerStrip * stride) adjacent = false
    }
    if (adjacent) values = numeric(data, starts[0], width * height * channels, kind, le)
  }
  if (!values) {
    check(!(head.type === 0 && (sampleFormat !== 1 || bits > 16)), '此 TIFF 的反向光度编码无法无损解码')
    const decoded = decodeTiff(data, { pages: [0] })[0]
    values = decoded.data
    if (head.type === 0) for (let i = 0; i < values.length; i++) values[i] = 2 ** bits - 1 - values[i]
    if (sampleFormat === 2)
      values = numeric(values.buffer as ArrayBuffer, values.byteOffset, values.length, kind, true)
  }
  check(values.length === width * height * channels, 'TIFF 像素数有误')
  const suffix = sampleFormat === 3 ? 'F' : sampleFormat === 2 ? 'S' : ''
  return {
    kind: 'raster',
    width,
    height,
    data: values,
    channels,
    format: 'TIFF · ' + bits + suffix,
    mode: bits > 8 && channels === 1 ? 'height' : 'image',
    inverted: head.type === 0,
    note: v.getUint32(end, le) ? '多页 TIFF 仅显示第一页' : undefined,
  }
}
// Both PNG and BMP pack the leftmost pixel into the most significant bits.
function packed(data: ArrayLike<number>, row: number, x: number, bits: number) {
  const offset = bits * x
  return (data[row + (offset >>> 3)] >>> (8 - bits - (offset & 7))) & ((1 << bits) - 1)
}
function grayBmp(data: ArrayBuffer) {
  const view = new DataView(data)
  check(data.byteLength >= 26 && view.getUint16(0) === 0x424d, 'BMP 文件头无效')
  if (data.byteLength < 54 || view.getUint32(14, true) < 40) return
  const w = view.getInt32(18, true),
    rows = view.getInt32(22, true),
    h = Math.abs(rows)
  shape(w, h)
  const bits = view.getUint16(28, true)
  if (![1, 4, 8].includes(bits) || view.getUint32(30, true) !== 0) return
  const off = view.getUint32(10, true),
    start = 14 + view.getUint32(14, true),
    stride = Math.ceil((w * bits) / 32) * 4
  check(off + stride * h <= data.byteLength, 'BMP 像素不完整')
  const n = view.getUint32(46, true) || 1 << bits
  if (n > 1 << bits || off < start + 4 * n) return
  const src = new Uint8Array(data)
  const palette = new Uint8Array(n)
  let direct = n === 256
  for (let i = 0; i < n; i++) {
    const j = start + 4 * i
    if (src[j] !== src[j + 1] || src[j + 1] !== src[j + 2]) return
    palette[i] = src[j]
    if (src[j] !== i) direct = false
  }
  const values = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const pos = off + (rows < 0 ? y : h - 1 - y) * stride
    if (direct) values.set(src.subarray(pos, pos + w), y * w)
    else
      for (let x = 0; x < w; x++) {
        const index = packed(src, pos, x, bits)
        check(index < n, 'BMP 调色板索引超出范围')
        values[y * w + x] = palette[index]
      }
  }
  return mono(values, w, h, 'BMP · ' + bits, 'image')
}
// Decode in stored orientation on both the command line and the worker.
// Camera masks and pixel coordinates refer to the stored raster.
function jpeg(bytes: ArrayBuffer): Raster {
  const { width, height, data } = decodeJPEG(new Uint8Array(bytes), {
    useTArray: true,
    formatAsRGBA: false,
    tolerantDecoding: false,
    maxResolutionInMP: 22,
    maxMemoryUsageInMB: 256,
  })
  shape(width, height, 3)
  check(data.length === width * height * 3, 'JPEG 像素数有误')
  for (let i = 0; i < data.length; i += 3)
    if (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2])
      return { kind: 'raster', width, height, data, channels: 3, mode: 'image', format: 'JPEG · RGB' }
  const values = new Uint8Array(width * height)
  for (let k = 0; k < values.length; k++) values[k] = data[3 * k]
  return mono(values, width, height, 'JPEG · 8', 'image')
}
async function browserDecode(data: ArrayBuffer, format: string): Promise<Raster> {
  check(
    typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function',
    '此图像格式需要在网页中打开',
  )
  const bmp = await createImageBitmap(new Blob([data]))
  try {
    const { width, height } = bmp
    shape(width, height, 4)
    const ctx = new OffscreenCanvas(width, height).getContext('2d')!
    ctx.drawImage(bmp, 0, 0)
    return {
      kind: 'raster',
      width,
      height,
      data: ctx.getImageData(0, 0, width, height).data,
      channels: 4,
      mode: 'image',
      format,
    }
  } finally {
    bmp.close()
  }
}
export async function decodeImage(data: ArrayBuffer, suffix: string): Promise<Raster> {
  if (suffix === 'jpg' || suffix === 'jpeg') return jpeg(data)
  if (suffix === 'npy') return npy(data, true)
  if (suffix === 'pfm' || suffix === 'pgm') return portable(data)
  if (suffix === 'tiff' || suffix === 'tif') return tiff(data)
  if (suffix === 'bmp') {
    const gray = grayBmp(data)
    if (gray) return gray
  }
  if (suffix === 'png') {
    const h = new DataView(data)
    check(h.byteLength >= 33 && h.getUint32(0) === 0x89504e47, 'PNG 文件头无效')
    shape(h.getUint32(16), h.getUint32(20), h.getUint8(25) === 0 ? 1 : 4)
    if (h.getUint8(28) === 0) {
      const png = decodePng(data, { checkCrc: true })
      const { width, height, data: values, channels, depth, transparency } = png
      if (png.palette) {
        const data = convertIndexedToRgb(png)
        return {
          kind: 'raster',
          width,
          height,
          data,
          channels: png.palette[0].length,
          mode: 'image',
          format: 'PNG · 调色板',
        }
      }
      if (depth < 8) {
        const stride = Math.ceil((width * depth) / 8)
        check(channels === 1 && values.length === stride * height, 'PNG 灰度数据长度异常')
        const pixels = new Uint8Array(width * height)
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) pixels[y * width + x] = packed(values, y * stride, x, depth)
        return { ...mono(pixels, width, height, 'PNG · ' + depth, 'image'), invalid: transparency?.[0] }
      }
      check(values.length === width * height * channels, 'PNG 数据长度异常')
      if (channels === 3 && transparency?.length === 3) {
        shape(width, height, 4)
        const rgba =
          depth === 16 ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4)
        for (let i = 0, j = 0; i < values.length; i += 3, j += 4) {
          const red = values[i],
            green = values[i + 1],
            blue = values[i + 2]
          rgba[j] = red
          rgba[j + 1] = green
          rgba[j + 2] = blue
          rgba[j + 3] =
            red === transparency[0] && green === transparency[1] && blue === transparency[2]
              ? 0
              : (1 << depth) - 1
        }
        return {
          kind: 'raster',
          width,
          height,
          data: rgba,
          channels: 4,
          mode: 'image',
          format: 'PNG · ' + depth,
        }
      }
      return {
        kind: 'raster',
        width,
        height,
        data: values,
        channels,
        mode: depth === 16 && channels === 1 ? 'height' : 'image',
        format: 'PNG · ' + depth,
        invalid: channels === 1 ? transparency?.[0] : undefined,
      }
    }
    check(h.getUint8(24) !== 16, '请先将隔行 16 位 PNG 转为非隔行格式')
  }
  return browserDecode(data, suffix.toUpperCase())
}

import type { Samples, Raster } from './model.ts'
import { check, shape, mono } from './model.ts'

const types = {
  u1: Uint8Array,
  i1: Int8Array,
  u2: Uint16Array,
  i2: Int16Array,
  u4: Uint32Array,
  i4: Int32Array,
  f4: Float32Array,
  f8: Float64Array,
}
export function numeric(
  buffer: ArrayBuffer,
  offset: number,
  count: number,
  kind: string,
  little: boolean,
): Samples {
  check(Object.hasOwn(types, kind), '不支持的数值类型 ' + kind)
  const Type = types[kind as keyof typeof types],
    bytes = Type.BYTES_PER_ELEMENT
  check(
    Number.isSafeInteger(count) &&
      count >= 0 &&
      offset >= 0 &&
      offset + count * bytes <= buffer.byteLength,
    '数字数组不完整',
  )
  const nativeLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
  if ((little === nativeLittle || bytes === 1) && offset % bytes === 0)
    return new Type(buffer, offset, count)
  const data = new Uint8Array(buffer, offset, count * bytes).slice()
  if (little !== nativeLittle && bytes > 1)
    for (let i = 0; i < data.length; i += bytes) data.subarray(i, i + bytes).reverse()
  return new Type(data.buffer)
}
export function npy(data: ArrayBuffer, color = false): Raster {
  const view = new DataView(data)
  check(
    view.byteLength >= 10 && view.getUint32(0) === 0x934e554d && view.getUint16(4) === 0x5059,
    'NPY 文件头无效',
  )
  const major = view.getUint8(6)
  check([1, 2, 3].includes(major), '不支持的 NPY 版本')
  const start = major === 1 ? 10 : 12
  const len = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true)
  check(len < 1024 * 1024 && start + len <= view.byteLength, 'NPY 文件头不完整')
  const text = new TextDecoder().decode(new Uint8Array(data, start, len))
  const dtype = text.match(/['"]descr['"]\s*:\s*['"]([<>|=]?)([biuf]\d+)['"]/)
  const dims = text
    .match(/['"]shape['"]\s*:\s*\(([\d,\s]+)\)/)?.[1]
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(Number)
  const order = text.match(/['"]fortran_order['"]\s*:\s*(True|False)/)?.[1]
  const stacked = color && dims?.length === 3 && [2, 3, 4].includes(dims[2])
  check(
    dtype && order && dims && (dims.length === 1 || dims.length === 2 || stacked),
    color ? '需要数值矩阵或 H × W × 2/3/4 数组' : '仅支持一维或二维数值 NPY',
  )
  const height = dims.length === 1 ? 1 : dims[0],
    width = stacked ? dims[1] : dims.at(-1)!,
    channels = stacked ? dims[2] : 1
  shape(width, height, channels)
  const offset = start + len,
    count = width * height * channels,
    type = dtype[2],
    le = dtype[1] !== '>'
  check(Number(type.slice(1)) * count + offset === view.byteLength, 'NPY 数组长度异常')
  let values: Samples
  if (type === 'i8' || type === 'u8') {
    values = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      const value = Number(
        type === 'i8' ? view.getBigInt64(offset + i * 8, le) : view.getBigUint64(offset + i * 8, le),
      )
      check(Number.isSafeInteger(value), 'NPY 含有超出双精度安全范围的整数')
      values[i] = value
    }
  } else if (type === 'f2') {
    const raw = numeric(data, offset, count, 'u2', le)
    values = Float32Array.from(raw, v => {
      const exponent = (v >> 10) & 31,
        frac = v & 1023,
        sign = v & 32768 ? -1 : 1
      if (exponent === 31) return frac ? NaN : sign * Infinity
      return sign * (exponent === 0 ? frac * 2 ** -24 : (1 + frac / 1024) * 2 ** (exponent - 15))
    })
  } else values = numeric(data, offset, count, type === 'b1' ? 'u1' : type, le)
  if (order === 'True' && (height > 1 || channels > 1)) {
    const copy = values.slice()
    for (let c = 0; c < channels; c++)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          copy[(y * width + x) * channels + c] = values[(c * width + x) * height + y]
    values = copy
  }
  return {
    kind: 'raster',
    width,
    height,
    channels,
    mode: stacked ? 'image' : 'height',
    data: values,
    format: 'NPY · ' + dtype[2],
  }
}
/** Unpickled C-order v1 arrays. Numeric offsets are aligned to 64 bytes. */
export function asNpy(values: Uint8Array | Float64Array, dims = [values.length]) {
  check(
    dims.every(d => Number.isSafeInteger(d) && d > 0) &&
      dims.reduce((a, b) => a * b, 1) === values.length,
    '数组尺寸不符',
  )
  const le = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
  const kind = values instanceof Uint8Array ? '|u1' : le ? '<f8' : '>f8'
  const dict = `{'descr': '${kind}', 'fortran_order': False, 'shape': (${dims.join(', ')},), }`
  const length = Math.ceil((dict.length + 11) / 64) * 64
  const header = new Uint8Array(length)
  header.set([0x93, 78, 85, 77, 80, 89, 1, 0])
  new DataView(header.buffer).setUint16(8, length - 10, true)
  header.set(new TextEncoder().encode(dict.padEnd(length - 11) + '\n'), 10)
  return new Blob([header, values as Uint8Array<ArrayBuffer> | Float64Array<ArrayBuffer>])
}
export function portable(data: ArrayBuffer): Raster {
  const src = new Uint8Array(data)
  let p = 0
  const gap = () => {
    while (p < src.length) {
      if (src[p] === 35) {
        while (p < src.length && src[p] !== 10) p++
      } else if (src[p] <= 32) p++
      else return
    }
  }
  const token = () => {
    gap()
    const start = p
    while (p < src.length && src[p] > 32 && src[p] !== 35) p++
    check(p > start && p - start < 100, '便携图像头或图像数据不完整')
    return new TextDecoder().decode(src.subarray(start, p))
  }
  const id = token(),
    w = Number(token()),
    h = Number(token()),
    max = Number(token())
  shape(w, h)
  check(['Pf', 'P2', 'P5'].includes(id) && Number.isFinite(max) && max !== 0, '仅支持灰度 PFM 和 PGM')
  check(src[p] <= 32, '图像头不完整')
  if (src[p] === 13 && src[p + 1] === 10) p++
  p++
  if (id === 'Pf') {
    const raw = numeric(data, p, w * h, 'f4', max < 0)
    const vals = new Float32Array(w * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) vals[y * w + x] = raw[(h - y - 1) * w + x] * Math.abs(max)
    return mono(vals, w, h, 'PFM · 32F')
  }
  check(Number.isInteger(max) && max > 0 && max <= 65535, 'PGM 最大灰度有误')
  const values =
    id === 'P2'
      ? max < 256
        ? new Uint8Array(w * h)
        : new Uint16Array(w * h)
      : numeric(data, p, w * h, max < 256 ? 'u1' : 'u2', false)
  if (id === 'P2')
    for (let i = 0; i < w * h; i++) {
      const n = Number(token())
      check(Number.isSafeInteger(n) && n >= 0 && n <= max, 'PGM 灰度超限')
      values[i] = n
    }
  return {
    ...mono(values, w, h, 'PGM · ' + (max < 256 ? 8 : 16), max < 256 ? 'image' : 'height'),
    white: max,
  }
}

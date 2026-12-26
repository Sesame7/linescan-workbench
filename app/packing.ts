import { check } from './model.ts'

// Pixel names refer to buffers, with each line starting at a byte boundary.
// Continuous packed, legacy GigE and MIPI use different orders even at 12 bpp.
export const packed = {
  p10: 'Mono10p',
  p12: 'Mono12p',
  p14: 'Mono14p',
  b10: '10 位 · 高位先行',
  b12: '12 位 · 高位先行',
  b14: '14 位 · 高位先行',
  g10: 'Mono10Packed',
  g12: 'Mono12Packed',
  y10: 'Y10P · MIPI',
  y12: 'Y12P · MIPI',
  y14: 'Y14P · MIPI',
}
export type Packing = keyof typeof packed
export const isPacked = (v: string): v is Packing => Object.hasOwn(packed, v)
export function packedWidth(cols: number, format: Packing) {
  const n = Number(format.slice(1))
  const group = format[0] === 'g' ? 2 : format[0] === 'y' ? (n === 12 ? 2 : 4) : 1
  check(cols % group === 0, packed[format] + ' 的列数应为 ' + group + ' 的倍数')
  return format[0] === 'g' ? (cols / 2) * 3 : Math.ceil((cols * n) / 8)
}

export function unpackLines(
  src: Uint8Array,
  format: Packing,
  cols: number,
  rows: number,
  skip: number,
  step: number,
) {
  const n = Number(format.slice(1)),
    mask = (1 << n) - 1,
    bits = n - 8,
    low = (1 << bits) - 1
  const dest = new Uint16Array(cols * rows)
  const group = bits === 4 ? 2 : 4
  for (let y = 0, j = 0; y < rows; y++) {
    let i = skip + y * step
    const end = j + cols
    if (format[0] === 'g') {
      while (j < end) {
        const v = src[i + 1]
        dest[j++] = (src[i] << bits) | (v & low)
        dest[j++] = (src[i + 2] << bits) | ((v >>> 4) & low)
        i += 3
      }
    } else if (format[0] === 'y') {
      while (j < end) {
        const hi = i
        i += group
        let residual = src[i++]
        if (bits === 6) {
          residual |= src[i++] << 8
          residual |= src[i++] << 16
        }
        for (let k = 0; k < group; k++) {
          dest[j++] = (src[hi + k] << bits) | (residual & low)
          residual >>>= bits
        }
      }
    } else {
      let buffer = 0,
        available = 0
      const lsb = format[0] === 'p'
      while (j < end) {
        while (available < n) {
          const next = src[i++]
          buffer = lsb ? buffer | (next << available) : (buffer << 8) | next
          available += 8
        }
        available -= n
        dest[j++] = lsb ? buffer & mask : (buffer >>> available) & mask
        if (lsb) buffer >>>= n
      }
    }
  }
  return dest
}

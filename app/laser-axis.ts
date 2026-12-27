import { check, type Bounds, type Dataset } from './model.ts'
import type { LaserSpec } from './laser.ts'
import { binaryBytes } from './base64.ts'

// Two camera coordinates per station, in sensor order. Keep the same precision
// through a JSON plan, a worker round-trip and a recropped height package.
export const maxStations = 16384
export const minSpan = 2
export interface LaserAxis {
  format: 'axis-1'
  length: number
  low: number
  high: number
  sign: 1 | -1
  values: string
}
export interface LaserCheck {
  z: number
  valid: number
  bias: number
  rms: number
  max: number
}
export interface LaserCalibration {
  format: 'laser-planes-1'
  axis: LaserAxis
  valid: number
  cols: number
  rows: number
  white: number | null
  saturation: number
  roi: Bounds
  vertical: boolean
  level: number | null
  minWidth: number
  maxWidth: number
  verification?: LaserCheck
}
const issue = '光条标定表无效'
export const knownHeight = (z: number) => Number.isFinite(z) && Math.abs(z) <= 1e9
export function makeAxis(low: number, high: number, sign: 1 | -1, pairs: Float64Array): LaserAxis {
  const length = pairs.length / 2
  check(Number.isInteger(length) && length >= 1 && length <= maxStations, issue)
  const view = new DataView(new ArrayBuffer(pairs.byteLength))
  pairs.forEach((p, i) => view.setFloat64(i * 8, p, true))
  const bytes = new Uint8Array(view.buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { format: 'axis-1', length, low, high, sign, values: btoa(binary) }
}
function decode(a: LaserAxis) {
  const { length, low, high, sign, values } = a
  check(
    a.format === 'axis-1' &&
      Number.isSafeInteger(length) &&
      length >= 1 &&
      length <= maxStations &&
      knownHeight(low) &&
      knownHeight(high) &&
      high - low >= 1e-9 &&
      (sign === 1 || sign === -1) &&
      typeof values === 'string' &&
      values.length === 4 * Math.ceil((length * 16) / 3),
    issue,
  )
  let binary
  try {
    binary = binaryBytes(values)
  } catch {
    throw new Error(issue)
  }
  check(binary.length === length * 16, issue)
  const src = new DataView(binary.buffer)
  const pixels = new Float64Array(length * 2)
  let valid = 0
  for (let j = 0; j < pixels.length; j += 2) {
    const p = (pixels[j] = src.getFloat64(j * 8, true))
    const q = (pixels[j + 1] = src.getFloat64((j + 1) * 8, true))
    if (Number.isNaN(p) && Number.isNaN(q)) continue
    check(p >= 0 && q >= 0 && p <= 1e9 && q <= 1e9 && sign * (q - p) >= minSpan, issue)
    valid++
  }
  return {
    valid,
    pixels,
    gain(i: number) {
      return (high - low) / (pixels[2 * i + 1] - pixels[2 * i])
    },
    height(i: number, p: number) {
      return low + (p - pixels[2 * i]) * this.gain(i)
    },
    position(i: number, z: number) {
      return pixels[2 * i] + (z - low) / this.gain(i)
    },
    contains(i: number, p: number) {
      return (p - pixels[2 * i]) * sign >= 0 && (pixels[2 * i + 1] - p) * sign >= 0
    },
  }
}
type LaserMap = ReturnType<typeof decode>
const cache = new WeakMap<LaserAxis, LaserMap>()
export function axisMap(axis: LaserAxis): LaserMap {
  const known = cache.get(axis)
  if (known) return known
  const result = decode(axis)
  Object.freeze(axis)
  cache.set(axis, result)
  return result
}
export function checkedAxis(a: LaserAxis, length: number): LaserAxis {
  check(a && a.length === length, issue)
  const table: LaserAxis = {
    format: a.format,
    length,
    low: a.low,
    high: a.high,
    sign: a.sign,
    values: a.values,
  }
  axisMap(table)
  return table
}
export function sliceAxis(a: LaserAxis, start: number, end: number) {
  check(start >= 0 && start < end && end <= a.length, issue)
  if (!start && end === a.length) return a
  return makeAxis(a.low, a.high, a.sign, axisMap(a).pixels.subarray(start * 2, end * 2))
}

export function checkedCalibration(ds: Dataset, s: LaserSpec, c: LaserCalibration): LaserCalibration {
  const { roi, vertical, level, minWidth, maxWidth } = s
  const { cols, rows } = ds,
    white = ds.imageWhite ?? null
  check(c && c.format === 'laser-planes-1' && c.roi, issue)
  check(c.rows === rows && c.cols === cols && c.white === white, '标定与当前图像尺寸或满量程不符')
  check(
    c.vertical === vertical &&
      c.level === level &&
      c.minWidth === minWidth &&
      c.maxWidth === maxWidth &&
      c.roi.left === roi.left &&
      c.roi.top === roi.top &&
      c.roi.right === roi.right &&
      c.roi.bottom === roi.bottom,
    '选区或提取条件已变，请清除标定后重新求解',
  )
  check(
    Number.isFinite(c.saturation) && c.saturation > 0 && (white === null || c.saturation <= white),
    issue,
  )
  const axis = checkedAxis(c.axis, vertical ? roi.bottom - roi.top : roi.right - roi.left)
  const { valid, pixels } = axisMap(axis)
  const start = vertical ? roi.left : roi.top,
    end = vertical ? roi.right : roi.bottom
  check(
    valid === c.valid && valid >= 3 && pixels.every(p => Number.isNaN(p) || (p >= start && p < end)),
    issue,
  )
  const value: LaserCalibration = {
    format: c.format,
    axis,
    valid,
    cols,
    rows,
    white,
    saturation: c.saturation,
    roi: { ...roi },
    vertical,
    level,
    minWidth,
    maxWidth,
  }
  if (c.verification !== undefined) {
    check(c.verification, issue)
    const { z, valid: n, bias, rms, max } = c.verification
    check(
      z > axis.low &&
        z < axis.high &&
        Number.isFinite(z) &&
        Number.isSafeInteger(n) &&
        n >= 3 &&
        n <= valid &&
        [bias, rms, max].every(Number.isFinite) &&
        rms >= 0 &&
        max >= 0 &&
        Math.abs(bias) <= rms * (1 + 1e-10) &&
        rms <= max * (1 + 1e-10),
      '核验记录无效',
    )
    value.verification = { z, valid: n, bias, rms, max }
  }
  return value
}

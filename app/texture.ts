import { check, type Dataset } from './model.ts'
import type { WindowData, Pace } from './window.ts'

// Version 1 fixes the feature definitions, quantisation and score convention.
// Model files carry only bounded numeric trees, never a program or an URL.
const scales = [4, 12, 24, 48]
export const features = 6 + 8 * scales.length
export const bins = 64
export const maxImages = 1024
export const maxTrees = 64
export const scoreUnit = 4096
export interface TextureModel {
  format: 'texture-1'
  white: number
  sources: string[]
  foregroundImages: number
  samples: number
  foreground: number
  initial: number
  trees: number[][]
}
export function knownWhite(ds: Dataset) {
  const white = ds.imageWhite
  check(
    ds.defaults.image && white && Number.isFinite(white) && white > 0,
    '像素模型需要已知满量程的灰度或彩色图像',
  )
  return white
}
export function checkedModel(ds: Dataset, v?: TextureModel): TextureModel {
  const error = '像素模型内容无效'
  check(v && v.format === 'texture-1', error)
  const { format, white, sources, foregroundImages, samples, foreground, trees, initial } = v
  check(white === knownWhite(ds), '模型和图像的满量程不符')
  check(
    Array.isArray(sources) &&
      sources.length >= 2 &&
      sources.length <= maxImages &&
      sources.every(q => typeof q === 'string' && /^[0-9a-f]{24}$/.test(q)) &&
      new Set(sources).size === sources.length,
    error,
  )
  check(
    [samples, foreground, foregroundImages, initial].every(Number.isSafeInteger) &&
      foregroundImages > 0 &&
      foregroundImages <= sources.length &&
      samples <= 1_000_000 &&
      foreground > 0 &&
      foreground < samples &&
      Math.abs(initial) <= 20 * scoreUnit,
    error,
  )
  check(Array.isArray(trees) && trees.length > 0 && trees.length <= maxTrees, error)
  const copy = trees.map(t => {
    check(
      Array.isArray(t) &&
        t.length === 7 &&
        t.every(
          (n, i) =>
            Number.isSafeInteger(n) &&
            (i < 3 ? n >= 0 && n < features * bins : Math.abs(n) <= scoreUnit),
        ),
      error,
    )
    return t.slice()
  })
  return {
    format,
    white,
    sources: sources.slice(),
    foregroundImages,
    samples,
    foreground,
    initial,
    trees: copy,
  }
}

// A centred, signed scale reserves fine bins for subtle contrasts.
const quant = (v: number) => Math.max(0, Math.min(63, Math.floor(32 + (32 * v) / (12 + Math.abs(v)))))
const common = (a: number, b: number) => (a * b > 0 ? (a > 0 ? Math.min(a, b) : Math.max(a, b)) : 0)
/** A sampled training pixel and a full-resolution inference pixel see the
 * same neighbourhood. Build the integrals once, before reusing data for scores. */
export function descriptor(a: WindowData, white: number) {
  const { width: w, height: h, data } = a
  check(a.valid === data.length, '像素模型需要完整图像，存在缺帧、透明或无效像素')
  const stride = w + 1
  const sum = new Float64Array((h + 1) * stride)
  const squares = new Float64Array(sum.length)
  const gain = 255 / white
  for (let y = 0, k = 0; y < h; y++) {
    let row = 0,
      sq = 0
    for (let x = 0, j = (y + 1) * stride + 1; x < w; x++, k++, j++) {
      const v = data[k] * gain
      check(v >= 0 && v <= 255.00001, '图像值超出模型输入范围')
      sum[j] = (row += v) + sum[j - stride]
      squares[j] = (sq += v * v) + squares[j - stride]
    }
  }
  function mean(l: number, t: number, r: number, b: number, arr = sum) {
    return (
      (arr[b * stride + r] - arr[b * stride + l] - (arr[t * stride + r] - arr[t * stride + l])) /
      ((r - l) * (b - t))
    )
  }
  const widths = scales.map(r => [Math.ceil(0.75 * r), Math.round(0.1 * r), Math.round(0.5 * r), r])
  const result = new Uint8Array(features)
  return (i: number) => {
    const x = i % w,
      y = Math.floor(i / w)
    const v = data[i] * gain
    result[0] = Math.min(63, v / 4)
    const narrow = mean(Math.max(0, x - 1), Math.max(0, y - 1), Math.min(w, x + 2), Math.min(h, y + 2))
    result[1] = quant(v - narrow)
    let previous = narrow
    for (let k = 0; k < 2; k++) {
      const r = k ? 26 : 7
      const l = Math.max(0, x - r),
        t = Math.max(0, y - r),
        right = Math.min(w, x + r + 1),
        b = Math.min(h, y + r + 1)
      const avg = mean(l, t, right, b)
      const variance = mean(l, t, right, b, squares) - avg * avg
      result[2 + k] = quant(previous - avg)
      result[4 + k] = Math.min(63, Math.sqrt(Math.max(0, variance)) * 1.5)
      previous = avg
    }
    let p = 6
    for (let k = 0; k < widths.length; k++) {
      const a = widths[k],
        half = a[0],
        thin = a[1],
        near = a[2],
        r = a[3]
      const l = Math.max(0, x - half),
        right = Math.min(w, x + half + 1)
      const t = Math.max(0, y - half),
        b = Math.min(h, y + half + 1)
      const cx = mean(l, Math.max(0, y - thin), right, Math.min(h, y + thin + 1))
      const up = y >= near ? cx - mean(l, Math.max(0, y - r), right, y - near + 1) : 0
      const down = y + near < h ? cx - mean(l, y + near, right, Math.min(h, y + r + 1)) : 0
      const cy = mean(Math.max(0, x - thin), t, Math.min(w, x + thin + 1), b)
      const left = x >= near ? cy - mean(Math.max(0, x - r), t, x - near + 1, b) : 0
      const rightSide = x + near < w ? cy - mean(x + near, t, Math.min(w, x + r + 1), b) : 0
      result[p++] = quant(common(up, down))
      result[p++] = quant((up + down) * 0.5)
      result[p++] = quant(Math.abs(up - down))
      result[p++] = quant(narrow - cx)
      result[p++] = quant(common(left, rightSide))
      result[p++] = quant((left + rightSide) * 0.5)
      result[p++] = quant(Math.abs(left - rightSide))
      result[p++] = quant(narrow - cy)
    }
    return result
  }
}
export const sigmoid = (v: number) => 1 / (1 + Math.exp(-v))
export function scoreOf(f: Uint8Array, m: TextureModel) {
  let score = m.initial
  for (let k = 0; k < m.trees.length; k++) {
    const t = m.trees[k],
      root = t[0]
    const path = Number(f[root >> 6] > (root & 63))
    const node = t[1 + path]
    score += t[3 + path * 2 + Number(f[node >> 6] > (node & 63))]
  }
  return 100 * sigmoid(score / scoreUnit)
}
export async function predict(a: WindowData, m: TextureModel, tick: Pace) {
  const at = descriptor(a, m.white)
  const { data } = a
  for (let i = 0; i < data.length; i++) {
    if ((i & 8191) === 0) await tick(0.24 + (0.38 * i) / data.length)
    data[i] = scoreOf(at(i), m)
  }
}

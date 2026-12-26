import { check, type Bounds, type Location } from './model.ts'
import { peerPosition, type Match } from './compare.ts'
import { median, type WindowData, type Pace } from './window.ts'
import { covers } from './matcher.ts'
import type { Spot } from './surface.ts'

export interface BlockPairs {
  box: Bounds
  step: number
  width: number
  height: number
  partial: number
  current: Float64Array
  reference: Float64Array
  count: Uint16Array
  refCount: Uint16Array
  median: number
  offset: number
  interleaved: boolean
}

export function blockAt(b: BlockPairs, p: Location) {
  return Math.floor((p.line - b.box.top) / b.step) * b.width + Math.floor((p.col - b.box.left) / b.step)
}

export function blockCenter(b: BlockPairs, k: number): Location {
  const half = b.step >> 1
  return {
    col: Math.min(b.box.right - 1, b.box.left + (k % b.width) * b.step + half),
    line: Math.min(b.box.bottom - 1, b.box.top + Math.floor(k / b.width) * b.step + half),
  }
}

export function toSource(b: BlockPairs, spots: Spot[]) {
  for (const p of spots) {
    const { left, top } = b.box
    const at = blockCenter(b, p.line * b.width + p.col)
    p.col = at.col
    p.line = at.line
    p.box = {
      left: left + p.box.left * b.step,
      right: left + p.box.right * b.step,
      top: top + p.box.top * b.step,
      bottom: top + p.box.bottom * b.step,
    }
  }
}

function sample(
  w: WindowData,
  p: Location,
  step: number,
  interleaved: boolean,
  buf: Float64Array,
  counts: Uint16Array,
  k: number,
) {
  const x = p.col - w.box.left - (step >> 1),
    y = p.line - w.box.top - (step >> 1)
  if (x < 0 || y < 0 || x + step > w.width || y + step > w.height) return NaN
  let n = 0,
    support = 0
  for (let j = 0; j < step; j++) {
    let covered = -1
    for (let i = 0, at = (y + j) * w.width + x; i < step; i++) {
      const v = w.data[at + i]
      if (!Number.isFinite(v)) continue
      buf[n++] = v
      // Only observed columns in this square can support one empty neighbour.
      if (interleaved) {
        const right = Math.min(step - 1, i + 1)
        support += right - Math.max(covered, i - 2)
        covered = right
      }
    }
  }
  counts[k] = n
  return covers(n, interleaved ? support : n, step * step) ? median(buf, n) : NaN
}

// The source grid is fixed to the ROI. Each opposite square is read at its
// registered centre. Reference squares may overlap when speeds differ.
export async function compareBlocks(
  a: WindowData,
  b: WindowData,
  m: Match,
  interleaved: boolean,
  mul: number,
  tick: Pace,
) {
  const step = m.block!,
    width = Math.ceil(a.width / step),
    height = Math.ceil(a.height / step)
  check(a.width >= step && a.height >= step, '选区不足一个完整分块')
  const total = width * height
  const current = new Float64Array(total).fill(NaN),
    reference = new Float64Array(total).fill(NaN)
  const count = new Uint16Array(total),
    refCount = new Uint16Array(total)
  const pairs: BlockPairs = {
    step,
    box: a.box,
    width,
    height,
    partial: total - Math.floor(a.width / step) * Math.floor(a.height / step),
    current,
    reference,
    count,
    refCount,
    offset: 0,
    median: NaN,
    interleaved,
  }
  const buf = new Float64Array(step * step),
    raw = new Float64Array(total)
  let valid = 0
  for (let k = 0; k < total; k++) {
    if (k % Math.ceil(65536 / (step * step)) === 0) await tick(0.52 + (0.1 * k) / total)
    if (((k % width) + 1) * step > a.width || (Math.floor(k / width) + 1) * step > a.height) continue
    const p = blockCenter(pairs, k)
    current[k] = sample(a, p, step, interleaved, buf, count, k) * mul
    reference[k] = sample(b, peerPosition(m, p.col, p.line), step, interleaved, buf, refCount, k) * mul
    if (Number.isFinite(current[k]) && Number.isFinite(reference[k])) {
      const d = current[k] - reference[k]
      check(Number.isFinite(d), '分块差值超出范围')
      raw[valid++] = d
    }
  }
  pairs.median = median(raw, valid)
  if (m.center) {
    check(valid >= 9, '可比分块不足 9 个，无法扣除中位差')
    pairs.offset = pairs.median
  }
  return pairs
}

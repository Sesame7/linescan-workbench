import { clamp } from './model.ts'

export interface Calibration {
  length: number
  shrink: number
  samples: [number, number][]
}
export type Pass = 'in' | 'out'
export type Correspondence = { frame: number; row: number; col: number; value?: number }
export const FIRST = { out: 32, in: 52 }
export const ROWS = 950
/** Account for the centers of downsampled pixels. The IN scan runs in reverse. */
export class Registration {
  private model: Calibration
  private gap: number
  private start: number
  constructor(calibration: Calibration) {
    this.model = calibration
    this.start = (calibration.shrink - 1) / 2
    this.gap = (calibration.length - calibration.shrink) / (calibration.samples.length - 1)
  }
  private delta(at: number) {
    const samples = this.model.samples
    const i = clamp((at - this.start) / this.gap, 0, samples.length - 1)
    const j = Math.min(samples.length - 2, Math.floor(i)),
      frac = i - j
    const a = samples[j],
      b = samples[j + 1]
    return { dx: (a[0] + (b[0] - a[0]) * frac) * 0.01, dy: (a[1] + (b[1] - a[1]) * frac) * 0.01 }
  }
  map(source: Pass, line: number, col: number) {
    const limit = this.model.length - 1
    if (source === 'out') {
      const { dx, dy } = this.delta(line)
      return { line: limit - line - dx, col: col + dy }
    }
    const target = limit - line
    // The fitted forward map is strictly increasing before reversing the IN pass.
    let lo = -2000,
      hi = limit + 2000
    for (let i = 0; i < 31; i++) {
      const m = (lo + hi) / 2
      if (m + this.delta(m).dx < target) lo = m
      else hi = m
    }
    const at = (lo + hi) / 2
    return { line: at, col: col - this.delta(at).dy }
  }
  match(source: Pass, frame: number, row: number, col: number): Correspondence {
    const loc = this.map(source, (frame - FIRST[source]) * ROWS + row, col)
    const line = Math.round(loc.line),
      q = Math.floor(line / ROWS)
    return {
      frame: FIRST[source === 'out' ? 'in' : 'out'] + q,
      row: line - q * ROWS,
      col: Math.round(loc.col),
    }
  }
}

/** Track narrow features in sensor columns. A vote requires both flanks on
 * the same row. Full-row loss, clipped edges and display filters cannot vote. */
export const minimumStripeRows = 32
const maxWidth = 4

export interface Band {
  first: number
  last: number
  /** Support of the least frequent column in this contiguous band. */
  hits: number
  rows: number
}
export const centerColumn = (band: Band) => Math.floor((band.first + band.last) / 2)

class Votes {
  private hits: Uint32Array
  private sample: Float64Array
  constructor(cols: number) {
    this.hits = new Uint32Array(cols)
    this.sample = new Float64Array(cols)
  }
  add(first: number, end: number, line: number) {
    if (!first || end - first > maxWidth) return
    for (let c = first; c < end; c++) {
      if (!this.hits[c]++) this.sample[c] = line
    }
  }
  *bands(rows: number, percent: number) {
    if (rows < minimumStripeRows) return
    const pass = (col: number) => this.hits[col] * 100 >= rows * percent
    for (let first = 1; first < this.hits.length - 1; first++) {
      if (!pass(first)) continue
      let last = first,
        hits = this.hits[first]
      while (pass(last + 1)) hits = Math.min(hits, this.hits[++last])
      const band = { first, last, hits, rows }
      yield { band, line: this.sample[centerColumn(band)] }
      first = last
    }
  }
}

export class HeightStripes {
  rows = 0
  private missing: Votes
  private prior = -1
  private run = 0
  private pending = 0
  constructor(cols: number) {
    this.missing = new Votes(cols)
  }
  reset() {
    this.prior = -1
    this.run = this.pending = 0
  }
  valid(col: number, line: number) {
    // Require adjacent returns on both sides. Some profilers routinely
    // place isolated measurements at every second or third column.
    if (col > this.prior + 1) {
      this.pending = this.run >= 2 ? this.prior + 1 : 0
      this.run = 0
    }
    if (++this.run === 2 && this.pending) this.missing.add(this.pending, col - 1, line)
    this.prior = col
  }
  *results(percent: number) {
    for (const item of this.missing.bands(this.rows, percent))
      yield { ...item, kind: 'stripeMissing' as const }
  }
}

export class ImageStripes {
  rows = 0
  private dark: Votes
  private bright: Votes
  private first = 0
  private second = NaN
  private prior = NaN
  private level = 0
  private pending = 0
  constructor(cols: number) {
    this.dark = new Votes(cols)
    this.bright = new Votes(cols)
  }
  reset() {
    this.prior = this.second = NaN
    this.level = this.pending = 0
  }
  sample(col: number, value: number, line: number) {
    const level = value <= 0.02 ? -1 : value >= 0.98 ? 1 : 0
    if (this.pending) {
      if (this.pending < 0 && value >= 0.1) this.dark.add(-this.pending, col - 1, line)
      if (this.pending > 0 && value <= 0.9) this.bright.add(this.pending, col - 1, line)
      this.pending = 0
    }
    if (level !== this.level) {
      if (this.level === -1 && value >= 0.1) this.pending = -this.first
      if (this.level === 1 && value <= 0.9) this.pending = this.first
      const bounded =
        level < 0 ? this.prior >= 0.1 && this.second >= 0.1 : this.prior <= 0.9 && this.second <= 0.9
      this.first = bounded ? col : 0
      this.level = level
    }
    this.second = this.prior
    this.prior = value
  }
  *results(percent: number) {
    for (const item of this.dark.bands(this.rows, percent))
      yield { ...item, kind: 'stripeDark' as const }
    for (const item of this.bright.bands(this.rows, percent))
      yield { ...item, kind: 'stripeBright' as const }
  }
}

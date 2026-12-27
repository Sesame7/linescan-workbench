import { channelAt, validAt, whiteOf } from './raster.ts'
import type { Engine } from './data.ts'
import { crc32 } from './zip.ts'
import { median } from './window.ts'
import { HeightStripes, ImageStripes, minimumStripeRows, type Band } from './stripes.ts'
import {
  check,
  lineCount,
  sourceAt,
  rowsForFrame,
  recordAt,
  type Dataset,
  type Options,
  type Raster,
  type Scalar,
} from './model.ts'

/** Exposure is a fraction of a known image range, never of a display stretch.
 * A blank white level means automatic for 8-bit images and unknown otherwise. */
export interface Criteria {
  white: number | null
  exposure: number
  detail: number
  coverage: number
  jump: number | null
  /** Absent in earlier recipes, null disables column checks. */
  stripe?: number | null
}
export const standard: Criteria = {
  white: null,
  exposure: 70,
  detail: 35,
  coverage: 10,
  jump: null,
  stripe: 90,
}
export function checkCriteria(criteria: Criteria) {
  check(
    [criteria.detail, criteria.coverage, criteria.exposure].every(
      v => Number.isFinite(v) && v >= 0 && v <= 100,
    ) &&
      criteria.exposure > 0 &&
      (criteria.stripe == null ||
        (Number.isFinite(criteria.stripe) && criteria.stripe >= 50 && criteria.stripe <= 100)) &&
      [criteria.white, criteria.jump].every(v => v === null || (Number.isFinite(v) && v > 0)),
    '检查阈值超出范围',
  )
}

export const causes = {
  missing: '缺帧',
  missingLine: '缺行',
  noX: '缺少 X',
  unreadable: '读取失败',
  duplicate: '重复帧',
  repeated: '相邻行相同',
  empty: '无有效值',
  dark: '暗部占比高',
  bright: '高亮占比高',
  soft: '细节变弱',
  low: '有效率低',
  jump: '轮廓跳变',
  stripeDark: '持续暗列',
  stripeBright: '持续亮列',
  stripeMissing: '持续缺测列',
}
export type Cause = keyof typeof causes
const loss = (kind: Cause) => ['missing', 'missingLine', 'unreadable', 'noX'].includes(kind)
export const urgent = (kind: Cause) => loss(kind) || kind === 'duplicate'
/** Keep the finding list chronological. Prefer data loss for the short
 * batch summary and use the same tie breaker on return to the scan. */
export function primaryFinding(items: Finding[], line?: number) {
  const list = line === undefined ? items : items.filter(f => f.start === line)
  return list.find(f => loss(f.kind)) ?? list.find(f => urgent(f.kind)) ?? list[0]
}
// Missing packets have an explicit absence mask. A delivered profile
// made entirely of invalid returns is a different acquisition problem.
function emptyCause(r: Raster, row: number): Cause {
  return r.absent?.subarray(row * r.width, (row + 1) * r.width).every(Boolean) ? 'missingLine' : 'empty'
}
export interface Finding {
  channel: Scalar
  kind: Cause
  /** Half-open interval in logical scan lines, independent of display direction. */
  start: number
  end: number
  score?: number
  ref?: number
  /** For a persistent band the line interval is a real example at the center column. */
  band?: Band
}
export interface FrameStats {
  channel: Scalar
  start: number
  end: number
  valid: number
  kept: number
  mean?: number
  dark: number
  bright: number
  white?: number
  detail?: number
  largestJump?: number
  status?: Cause
  duplicateOf?: number
}
export interface Report {
  criteria: Criteria
  limits: Pick<Options, 'offset' | 'missing' | 'floor' | 'ceiling'>
  lines: number
  cols: number
  frames: FrameStats[]
  findings: Finding[]
  counts: Partial<Record<Cause, number>>
  omitted: number
  histogram: number[]
  stripeRows: Partial<Record<Scalar, number>>
  jumpLimit?: number
}

function equalRange(a: ArrayLike<number>, ai: number, b: ArrayLike<number>, bi: number, n: number) {
  for (let i = 0; i < n; i++) {
    const x = a[ai + i],
      y = b[bi + i]
    if (x !== y && !(Number.isNaN(x) && Number.isNaN(y))) return false
  }
  return true
}
function same(a: Raster, b: Raster, row = 0, other = 0, n = a.width * a.height) {
  const ai = row * a.width,
    bi = other * b.width
  return (
    a.width === b.width &&
    (n === a.width || a.height === b.height) &&
    a.channels === b.channels &&
    a.data.constructor === b.data.constructor &&
    a.invalid === b.invalid &&
    a.white === b.white &&
    !!a.inverted === !!b.inverted &&
    equalRange(a.data, ai * a.channels, b.data, bi * b.channels, n * a.channels) &&
    !!a.mask === !!b.mask &&
    (!a.mask || equalRange(a.mask, ai, b.mask!, bi, n)) &&
    !!a.axis === !!b.axis &&
    !!a.worldY === !!b.worldY &&
    (!a.worldY || equalRange(a.worldY, ai, b.worldY!, bi, n)) &&
    (!a.axis ||
      (a.axis.length === b.axis!.length &&
        (a.axis.length > a.width
          ? equalRange(a.axis, ai, b.axis!, bi, n)
          : equalRange(a.axis, 0, b.axis!, 0, a.width))))
  )
}
// Cheap candidate lookup only. Every match is verified against all decoded samples.
function candidate(r: Raster) {
  const values: number[] = []
  const step = Math.max(1, Math.floor(r.data.length / 43))
  for (let i = 0; i < r.data.length; i += step) values.push(r.data[i])
  return values.join('/')
}
type Candidates = Map<string, number | Map<string, number[]>>
function fingerprint(r: Raster, x?: Raster) {
  return [r.data, r.mask, r.axis, r.worldY, x?.data, x?.mask, x?.axis]
    .map(a => (a ? crc32(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)) : ''))
    .join('/')
}
/** Sparse profiles may have long runs of identical background at every probe column.
 * Subdivide these buckets once to avoid a quadratic number of file reads. */
async function duplicate(
  engine: Engine,
  seen: Candidates,
  frame: number,
  channel: Scalar,
  r: Raster,
  x?: Raster,
) {
  const key = candidate(r) + '|' + (x ? candidate(x) : '')
  const previous = seen.get(key)
  if (previous == null) {
    seen.set(key, frame)
    return
  }
  const rawKey = typeof previous === 'number' ? '' : fingerprint(r, x)
  const matches = typeof previous === 'number' ? [previous] : (previous.get(rawKey) ?? [])
  for (const id of matches) {
    const prior = await engine.layer(id, channel)
    const px = x ? await engine.layer(id, 'x') : undefined
    if (!prior) continue
    if (same(r, prior) && (!x || (px && same(x, px)))) return id
    if (typeof previous === 'number') {
      const first = fingerprint(prior, px),
        next = fingerprint(r, x)
      const groups = new Map([[first, [id]]])
      groups.set(next, first === next ? [id, frame] : [frame])
      seen.set(key, groups)
      return
    }
  }
  if (typeof previous !== 'number') {
    matches.push(frame)
    previous.set(rawKey, matches)
  }
}
class Findings {
  private previous = new Map<string, Finding>()
  private report: Report
  private lengths = new Map<string, number>()
  constructor(report: Report) {
    this.report = report
  }
  reset() {
    this.previous.clear()
  }
  add(
    channel: Scalar,
    kind: Cause,
    start: number,
    end: number,
    score?: number,
    ref?: number,
    band?: Band,
  ) {
    const { counts, findings } = this.report
    const id = channel + kind
    const last = this.previous.get(id)
    if (!band && last && last.end === start && last.ref === ref && kind !== 'duplicate') {
      last.end = end
      if (score != null && last.score != null)
        last.score = (kind === 'low' || kind === 'soft' ? Math.min : Math.max)(last.score, score)
      return
    }
    const item = { channel, kind, start, end, score, ref, band }
    this.previous.set(id, item)
    counts[kind] = (counts[kind] ?? 0) + 1
    const n = this.lengths.get(id) ?? 0
    // A corrupt alternating signal should not exhaust memory or hide other types of finding.
    if (n >= 8000) this.report.omitted++
    else {
      findings.push(item)
      this.lengths.set(id, n + 1)
    }
  }
}
function whiteLevel(r: Raster, user: number | null) {
  if (user != null) return user
  return whiteOf(r)
}
interface Previous {
  raster: Raster
  x?: Raster
  row: number
}
function isRepeat(prev: Previous | undefined, r: Raster, x: Raster | undefined, row: number) {
  return (
    !!prev &&
    same(r, prev.raster, row, prev.row, r.width) &&
    !!x === !!prev.x &&
    (!x || same(x, prev.x!, row, prev.row, r.width))
  )
}
/** Relative high-frequency content in short strips. Compare to nearby textured strips only. */
class Sharpness {
  private history: number[] = []
  private energy = 0
  private count = 0
  private start = 0
  reset() {
    this.count = 0
    this.energy = 0
    this.history = []
  }
  add(line: number, score: number, block: number, threshold: number, found: Findings, last: boolean) {
    if (!this.count) this.start = line
    this.energy += score
    if (++this.count < block && !last) return
    const current = this.energy / this.count
    const baseline = this.history.length >= 3 ? median(Float64Array.from(this.history)) : 0
    if (baseline > 1e-8 && current > 0 && current * 100 < baseline * threshold)
      found.add('image', 'soft', this.start, line + 1, (100 * current) / baseline)
    this.history.push(current)
    if (this.history.length > 12) this.history.shift()
    this.count = 0
    this.energy = 0
  }
}

function imageRow(
  r: Raster,
  row: number,
  line: number,
  prev: Previous | undefined,
  frame: FrameStats,
  report: Report,
  found: Findings,
  focus: Sharpness,
  stripes?: ImageStripes,
) {
  const { data, channels, width } = r
  const { white } = frame
  let sum = 0,
    squares = 0,
    gradient = 0,
    pairs = 0,
    n = 0,
    bright = 0,
    dark = 0
  let last = NaN,
    lo = Infinity,
    hi = -Infinity
  const end = (row + 1) * width
  stripes?.reset()
  for (let k = row * width; k < end; k++) {
    const i = channels * k
    const v = channels >= 3 ? data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722 : data[i]
    if (
      !Number.isFinite(v) ||
      v === r.invalid ||
      (r.mask && !r.mask[k]) ||
      (channels % 2 === 0 && !data[i + channels - 1])
    ) {
      last = NaN
      stripes?.reset()
      continue
    }
    sum += v
    squares += v * v
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
    if (Number.isFinite(last)) {
      gradient += Math.abs(v - last)
      pairs++
    }
    last = v
    n++
    if (white != null) {
      const f = r.inverted ? 1 - v / white : v / white
      stripes?.sample(k - row * width, f, line)
      report.histogram[Math.min(31, Math.max(0, Math.floor(f * 32)))]++
      if (f <= 0.02) dark++
      if (f >= 0.98) bright++
    }
  }
  const { exposure, detail } = report.criteria
  if (stripes && white != null && n) stripes.rows++
  if (!n) found.add('image', emptyCause(r, row), line, line + 1)
  else {
    if (dark * 100 >= n * exposure) found.add('image', 'dark', line, line + 1, (dark * 100) / n)
    if (bright * 100 >= n * exposure) found.add('image', 'bright', line, line + 1, (bright * 100) / n)
    if (hi > lo && isRepeat(prev, r, undefined, row)) found.add('image', 'repeated', line, line + 1)
  }
  const sd = Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2))
  const sharp = pairs && sd > 0 ? gradient / pairs / sd : 0
  frame.detail = (frame.detail ?? 0) + sharp
  // Exposure loss and a featureless background do not form a focus reference.
  if (!pairs || sd <= (white ?? 0) * 0.02 || Math.max(dark, bright) > n * 0.6) focus.reset()
  else
    focus.add(
      line,
      sharp,
      Math.min(r.height, 16),
      detail,
      found,
      row === r.height - 1 || line + 1 === report.lines,
    )
  frame.dark += dark
  frame.bright += bright
  frame.valid += n
  frame.kept += n
  frame.mean = (frame.mean ?? 0) + sum
}

function heightRow(
  ds: Dataset,
  settings: Options,
  r: Raster,
  x: Raster | undefined,
  row: number,
  line: number,
  prev: Previous | undefined,
  frame: FrameStats,
  report: Report,
  found: Findings,
  diff: Float64Array,
  stripes?: HeightStripes,
) {
  let n = 0,
    kept = 0,
    sum = 0,
    lo = Infinity,
    hi = -Infinity
  const { width } = r
  const start = row * width,
    stride = Math.max(1, Math.ceil(width / diff.length)) | 1
  let columns = 0,
    count = 0
  stripes?.reset()
  for (let col = 0; col < width; col++) {
    const k = start + col
    if (!validAt(r, x, k, settings, ds)) continue
    stripes?.valid(col, line)
    const v = channelAt(r, k)
    n++
    if (
      (report.limits.floor == null || v >= report.limits.floor) &&
      (report.limits.ceiling == null || v <= report.limits.ceiling)
    )
      kept++
    sum += v
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
    if (prev && col % stride === 0) {
      columns++
      const j = prev.row * width + col
      if (validAt(prev.raster, prev.x, j, settings, ds))
        diff[count++] = Math.abs(v - channelAt(prev.raster, j))
    }
  }
  if (stripes && n) stripes.rows++
  if (!n) found.add('height', emptyCause(r, row), line, line + 1)
  else if (n * 100 < width * report.criteria.coverage)
    found.add('height', 'low', line, line + 1, (n * 100) / width)
  if (hi > lo && isRepeat(prev, r, x, row)) found.add('height', 'repeated', line, line + 1)
  if (count >= Math.max(Math.min(4, width), columns * 0.25, Math.ceil(width / stride) * 0.1)) {
    const jump = median(diff, count)
    frame.largestJump = Math.max(frame.largestJump ?? 0, jump)
    if (jump > report.jumpLimit!) found.add('height', 'jump', line, line + 1, jump)
  }
  frame.valid += n
  frame.kept += kept
  frame.mean = (frame.mean ?? 0) + sum
}

export async function inspectScan(
  engine: Engine,
  settings: Options,
  criteria: Criteria = standard,
  progress?: (done: number, total: number) => void,
): Promise<Report> {
  const ds = engine.active,
    lines = lineCount(ds)
  const { offset, missing, floor, ceiling } = settings
  check(ds.cols && lines && ds.kind !== 'points', '需要有序扫描数据')
  checkCriteria(criteria)
  const range = ds.defaults.height
  const report: Report = {
    criteria,
    lines,
    cols: ds.cols,
    limits: { offset, missing, floor, ceiling },
    frames: [],
    findings: [],
    counts: {},
    omitted: 0,
    histogram: Array(32).fill(0),
    stripeRows: {},
    jumpLimit: range ? (criteria.jump ?? (range.high - range.low) * 0.03) : undefined,
  }
  // The invalid sentinel is part of the source interpretation. Display clipping is accounted for separately.
  const raw = { ...settings, floor: null, ceiling: null }
  const found = new Findings(report)
  const diff = new Float64Array(256)
  const channels = (['image', 'height'] as const).filter(c => settings[c])
  const total = lines * channels.length
  let done = 0,
    tick = performance.now()
  progress?.(0, total)
  const pause = async () => {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    progress?.(done, total)
    tick = performance.now()
  }
  for (const channel of channels) {
    const lag = channel === 'height' ? offset : 0
    const seen: Candidates = new Map()
    const focus = new Sharpness()
    const enabled = criteria.stripe != null && lines >= minimumStripeRows && ds.cols >= 5
    const light = enabled && channel === 'image' ? new ImageStripes(ds.cols) : undefined
    const depth = enabled && channel === 'height' ? new HeightStripes(ds.cols) : undefined
    let prev: Previous | undefined
    for (let start = 0; start < lines; ) {
      const { frame, row } = sourceAt(ds, start, lag)
      const end = Math.min(lines, start + rowsForFrame(ds, frame) - row)
      const stats: FrameStats = { channel, start, end, valid: 0, kept: 0, dark: 0, bright: 0 }
      report.frames.push(stats)
      let r: Raster | undefined, x: Raster | undefined
      try {
        r = await engine.layer(frame, channel)
        if (!r) stats.status = 'missing'
        else if (channel === 'height' && ds.paired) {
          x = await engine.layer(frame, 'x')
          if (!x) stats.status = 'noX'
        }
      } catch {
        stats.status = 'unreadable'
      }
      if (!r || stats.status) {
        found.add(channel, stats.status ?? 'missing', start, end)
        prev = undefined
        focus.reset()
        done += end - start
      } else {
        if (channel === 'image') stats.white = whiteLevel(r, criteria.white)
        if (ds.frames > 1 && !ds.streamLines && ds.solo == null) {
          const original = await duplicate(engine, seen, frame, channel, r, x)
          if (original != null) {
            stats.duplicateOf = original
            found.add(channel, 'duplicate', start, end, undefined, original)
          }
        }
        for (let line = start; line < end; line++) {
          const i = row + line - start
          if (channel === 'image') imageRow(r, i, line, prev, stats, report, found, focus, light)
          else heightRow(ds, raw, r, x, i, line, prev, stats, report, found, diff, depth)
          prev = { raster: r, x, row: i }
          done++
          if ((line & 15) === 15 && performance.now() - tick >= 36) await pause()
        }
        if (stats.valid) stats.mean = stats.mean! / stats.valid
        else stats.mean = undefined
        if (stats.detail != null) stats.detail /= end - start
      }
      start = end
      if (performance.now() - tick >= 36) await pause()
    }
    const stripes = light ?? depth
    if (stripes && criteria.stripe != null) {
      report.stripeRows[channel] = stripes.rows
      for (const { line, kind, band } of stripes.results(criteria.stripe))
        found.add(channel, kind, line, line + 1, (band.hits * 100) / band.rows, undefined, band)
    }
    found.reset()
  }
  progress?.(total, total)
  report.findings.sort((a, b) => a.start - b.start || b.end - a.end)
  return report
}

export function position(ds: Dataset, report: Report, channel: Scalar, line: number) {
  return ds.record ?? recordAt(ds, line, channel === 'height' ? report.limits.offset : 0)
}

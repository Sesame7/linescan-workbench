import { cell } from './csv.ts'
import { causes, position, type Finding, type Report } from './inspection.ts'
import type { Dataset, Scalar } from './model.ts'

export function summarize(r: Report, c: Scalar) {
  let valid = 0,
    kept = 0,
    received = 0,
    dark = 0,
    bright = 0,
    known = 0,
    sum = 0,
    detail = 0,
    rows = 0
  const total = r.cols * r.lines
  for (const f of r.frames) {
    if (f.channel !== c || f.status) continue
    received += r.cols * (f.end - f.start)
    valid += f.valid
    kept += f.kept
    dark += f.dark
    bright += f.bright
    known += f.white == null ? 0 : f.valid
    sum += (f.mean ?? 0) * f.valid
    detail += (f.detail ?? 0) * (f.end - f.start)
    rows += f.end - f.start
  }
  return { valid, kept, received, total, dark, bright, known, mean: sum / valid, detail: detail / rows }
}
export function findingPosition(ds: Dataset, r: Report, f: Finding) {
  if (f.band) return '列 ' + f.band.first + (f.band.first === f.band.last ? '' : '–' + f.band.last)
  const a = position(ds, r, f.channel, f.start),
    b = position(ds, r, f.channel, f.end - 1)
  const label = (ds.frames > 1 && !ds.streamLines) || ds.record ? '帧 ' + a.frame + ' · ' : ''
  return (
    label +
    '行 ' +
    a.row +
    (a.frame !== b.frame ? ' – 帧 ' + b.frame + ' · 行 ' + b.row : b.row !== a.row ? '–' + b.row : '')
  )
}
export function inspectionCSV(ds: Dataset, r: Report) {
  const { criteria, limits } = r
  const out = [
    'type,channel,first_frame,first_row,last_frame,last_row,first_scan_line,last_scan_line,cause,description,score,duplicate_of,expected,valid,kept,mean,dark,bright,white_level,detail,max_jump,missing_value,minimum,maximum,offset_lines,exposure_percent,detail_percent,coverage_percent,jump_limit,omitted_intervals,stripe_threshold_percent,stripe_rows,first_column,last_column,minimum_hits',
  ]
  const fields = (channel: Scalar, start: number, end: number) => {
    const a = position(ds, r, channel, start),
      b = position(ds, r, channel, end - 1)
    return [
      channel,
      a.frame,
      a.row,
      b.frame,
      b.row,
      ds.record?.scanLine ?? start,
      ds.record?.scanLine ?? end - 1,
    ]
  }
  const options = [
    limits.missing,
    limits.floor,
    limits.ceiling,
    limits.offset,
    criteria.exposure,
    criteria.detail,
    criteria.coverage,
    r.jumpLimit,
    r.omitted,
    criteria.stripe,
  ]
  for (const f of r.frames) {
    const kind = f.status ?? (f.duplicateOf != null ? 'duplicate' : undefined)
    out.push(
      [
        'frame',
        ...fields(f.channel, f.start, f.end),
        kind,
        kind && cell(causes[kind]),
        null,
        f.duplicateOf,
        (f.end - f.start) * r.cols,
        f.valid,
        f.kept,
        f.mean,
        f.white != null ? f.dark : null,
        f.white != null ? f.bright : null,
        f.white,
        f.detail,
        f.largestJump,
        ...options,
        r.stripeRows[f.channel],
        null,
        null,
        null,
      ].join(','),
    )
  }
  for (const f of r.findings) {
    out.push(
      [
        f.band ? 'stripe' : 'interval',
        ...fields(f.channel, f.start, f.end),
        f.kind,
        cell(causes[f.kind]),
        f.score,
        f.ref,
        ...Array(9).fill(null),
        ...options,
        r.stripeRows[f.channel],
        f.band?.first,
        f.band?.last,
        f.band?.hits,
      ].join(','),
    )
  }
  return out.join('\r\n') + '\r\n'
}

import { peakGaps, type Coverage, type Peaks } from './analysis.ts'
import { recordAt, type Dataset, type Options, type Region, version } from './model.ts'
import type { Pattern } from './pattern.ts'
import type { Scale } from './scale.ts'
const number = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? String(n) : '')
export function regionCSV(
  r: Region,
  peaks: Peaks | undefined,
  ds: Dataset,
  lag: number,
  quality?: Coverage,
  opts?: Options,
  pattern?: Pattern,
  sampleBand = false,
  scale: Scale = {},
) {
  const marks = new Map<number, string>()
  const spacing = new Map((pattern?.gaps ?? (peaks ? peakGaps(peaks) : [])).map(g => [g.to, g]))
  peaks?.main.forEach(i => marks.set(i, 'main'))
  peaks?.weak.forEach(i => marks.set(i, 'weak_edge'))
  const { left, right, top, bottom } = r.box
  const factor = r.along
    ? scale.pitch
    : r.channel === 'height' && (ds.axis || ds.paired)
      ? undefined
      : scale.column
  const rule = pattern?.rule
  const rows = [
    'position,frame,row,column,value,valid_count,peak,first_column,last_column,first_scan_line,last_scan_line' +
      (quality
        ? ',coverage_percent,limit_percent,review,minimum,maximum,missing_value,offset_lines'
        : '') +
      (peaks ? ',pitch,peak_spacing,deviation_percent,review_spacing' : '') +
      (pattern
        ? ',axis,polarity,aggregation,channel,valid_percent,main_count,weak_count,confidence,target_count,max_weak,nominal_spacing,tolerance_percent,min_valid_percent,spacing_mm,mm_per_position,status,issue,offset_lines,minimum,maximum,missing_value,workbench_version'
        : ''),
  ]
  for (let i = 0; i < r.data.length; i++) {
    const src = recordAt(ds, r.reversed ? bottom - 1 - i : top + i, r.channel === 'height' ? lag : 0)
    const extra = quality
      ? [
          quality.values[i],
          quality.threshold,
          Number(quality.values[i] < quality.threshold),
          opts?.floor,
          opts?.ceiling,
          opts?.missing,
          lag,
        ]
      : []
    const gap = spacing.get(i)
    rows.push(
      [
        i,
        r.along ? src.frame : '',
        r.along ? src.row : '',
        r.along ? '' : left + i,
        number(r.data[i]),
        r.counts[i],
        marks.get(i) || '',
        left,
        right - 1,
        top,
        bottom - 1,
        ...extra,
        ...(peaks ? [peaks.pitch, gap?.gap, gap?.deviation, gap ? Number(gap.review) : null] : []),
        ...(pattern && rule
          ? [
              r.along ? 'line' : 'column',
              rule.inverted ? 'valley' : 'peak',
              sampleBand ? 'median_step_4' : 'mean',
              r.channel,
              pattern.fraction,
              peaks?.main.length,
              peaks?.weak.length,
              peaks?.score,
              rule.count,
              rule.weak,
              rule.pitch,
              rule.tolerance,
              rule.minValid,
              factor && gap ? factor * gap.gap : null,
              factor,
              pattern.verdict,
              pattern.issue.replaceAll(',', ''),
              lag,
              opts?.floor,
              opts?.ceiling,
              opts?.missing,
              version,
            ]
          : []),
      ].join(','),
    )
  }
  return rows.join('\r\n') + '\r\n'
}

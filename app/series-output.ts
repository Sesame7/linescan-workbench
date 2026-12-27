import { acquired, sourceFields, sourceValues } from './provenance.ts'
import { cell } from './csv.ts'
import { recordAt, version, type Dataset } from './model.ts'
import {
  INVALID,
  LOW,
  interval,
  stateLabel,
  contourDelta,
  why,
  type Grade,
  type Series,
  type SweepJob,
} from './series.ts'

/** Emit bounded chunks so long recordings never need a single giant JS string.
 * Independent of trend decimation, current page, and display orientation. */
export async function seriesCSV(
  ds: Dataset,
  job: SweepJob,
  series: Series,
  g: Grade,
  progress?: (done: number, total: number) => void,
) {
  const { channel, tool, pins, start } = series.spec
  const { edges, tracking, seam, contour } = series.spec
  const { settings, scale } = job
  const { rule, field } = g
  const offset = channel === 'height' ? settings.offset : 0
  const parts: BlobPart[] = [
    '\ufeff' +
      [
        'scan_line',
        'frame',
        'row',
        ...(ds.cut ? sourceFields : []),
        'status',
        'reason',
        'valid_percent',
        'metric',
        'value',
        'unit',
        ...series.fields.flatMap(f => [f.id + '_value', f.id + '_unit']),
        ...(g.fit ? ['fitted_value', 'slope_per_line', 'residual_pv', 'residual_rms'] : []),
        ...(g.fit?.zone
          ? [
              'zone_width',
              'zone_tolerance',
              'zone_angle_deg',
              'zone_lower_line',
              'zone_upper_line',
              'zone_edge_a_line',
              'zone_edge_b_line',
            ]
          : []),
        'interval_first_line',
        'interval_last_line',
        'worst_scan_line',
        ...(tracking ? ['shift_columns', 'match_score', 'search_radius', 'min_match'] : []),
        ...(edges ? ['edge_a_column', 'edge_b_column', 'polarity', 'raw_level', 'min_contrast'] : []),
        ...(seam
          ? [
              'edge_a_column',
              'edge_b_column',
              'protrusion_sign',
              tool === 'joint' ? 'width_depth_mm' : 'width_level_mm',
            ]
          : []),
        ...(tool === 'groove' ? ['half_a_column', 'half_b_column'] : []),
        ...(contour
          ? [
              'min_delta_column',
              'max_delta_column',
              'signed_peak_value',
              'reference_axis',
              'reference_line',
              'reference_last_line',
              'reference_knots',
              'subtract_median',
            ]
          : []),
        'channel',
        'tool',
        'col_a',
        'col_b',
        'col_c',
        'col_d',
        'lower_limit',
        'upper_limit',
        'min_consecutive',
        'min_valid_percent',
        'offset_lines',
        'missing_value',
        'minimum',
        'maximum',
        'column_mm',
        'line_mm',
        'x_mm',
        'z_mm',
        'column_step',
        'line_pitch',
        'source_kind',
        'sample_step',
        'workbench_version',
      ].join(',') +
      '\r\n',
  ]
  const suffix =
    ',' +
    [
      channel,
      tool,
      pins[0],
      pins[1],
      pins[2],
      pins[3],
      rule.low,
      rule.high,
      rule.consecutive,
      rule.minValid,
      offset,
      settings.missing,
      settings.floor,
      settings.ceiling,
      scale.column,
      scale.pitch,
      scale.x,
      scale.z,
      settings.step,
      settings.pitch,
      ds.reference ? 'reference' : ds.strip ? 'strip' : ds.presets || 'file',
      1,
      version,
    ].join(',') +
    '\r\n'
  const finite = (v: number) => (Number.isFinite(v) ? v : '')
  let range: ReturnType<typeof interval> | undefined
  let previous = performance.now()
  for (let block = 0; block < g.count; block += 4096) {
    const chunk: string[] = []
    const stop = Math.min(g.count, block + 4096)
    for (let i = block; i < stop; i++) {
      const line = start + i,
        { frame, row } = recordAt(ds, line, offset)
      const invalid = g.state[i] === INVALID
      const rowData: (string | number)[] = [
        line,
        frame,
        row,
        ...(ds.cut
          ? sourceValues(acquired(ds.cut, line, channel === 'height' ? offset : undefined)).map(
              v => v ?? '',
            )
          : []),
        stateLabel(g, i),
        invalid ? cell(why(series, rule, i)) : '',
        series.coverage[i],
        field.id,
        invalid ? '' : g.values[i],
        field.unit,
      ]
      for (let k = 0; k < series.fields.length; k++)
        rowData.push(finite(series.values[k][i]), series.fields[k].unit)
      if (g.fit)
        rowData.push(
          invalid ? '' : finite(g.fit.intercept + g.fit.slope * i),
          finite(g.fit.slope),
          finite(g.max - g.min),
          finite(Math.hypot(g.mean, g.deviation)),
        )
      if (g.fit?.zone) {
        const z = g.fit.zone
        rowData.push(
          z.width,
          rule.high === null ? '' : rule.high * 2,
          z.angle,
          start + z.lower,
          start + z.upper,
          start + z.first,
          start + z.last,
        )
      }
      if (g.state[i] >= LOW) {
        if (!range || i >= range.end) range = interval(series, g, i)
        rowData.push(start + range.start, start + range.end - 1, invalid ? '' : start + range.worst)
      } else rowData.push('', '', '')
      if (tracking)
        rowData.push(
          finite(series.offsets![i]),
          finite(series.matches![i]),
          tracking.radius,
          tracking.minimum,
        )
      if (edges)
        rowData.push(
          finite(series.leftEdges![i]),
          finite(series.rightEdges![i]),
          edges.polarity,
          edges.level ?? '',
          edges.contrast,
        )
      if (seam)
        rowData.push(finite(series.leftEdges![i]), finite(series.rightEdges![i]), seam.sign, seam.level)
      if (tool === 'groove') rowData.push(finite(series.leftEdges![i]), finite(series.rightEdges![i]))
      if (contour) {
        const { low, high } = series.extremeCols!
        rowData.push(
          low[i] < 0 ? '' : low[i],
          high[i] < 0 ? '' : high[i],
          finite(contourDelta(series, i)),
          contour.axis,
          contour.line ?? '',
          contour.end ? contour.end - 1 : (contour.line ?? ''),
          contour.x.length,
          Number(contour.center),
        )
      }
      chunk.push(rowData.join(',') + suffix)
    }
    parts.push(new Blob([chunk.join('')]))
    if (performance.now() - previous > 50) {
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      progress?.(stop, g.count)
      previous = performance.now()
    }
  }
  return new Blob(parts, { type: 'text/csv;charset=utf-8' })
}

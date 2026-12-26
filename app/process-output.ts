import {
  inputPoint,
  recordAt,
  version,
  type Dataset,
  type Options,
  type Cloud,
  type Bounds,
} from './model.ts'
import type { Processed } from './processing.ts'
import type { Refinement } from './refinement.ts'
import type { Preview } from './process-view.ts'
import { evaluateParts } from './part-rule.ts'

export interface OutputContext {
  ds: Dataset
  settings: Options
  source: Cloud
  area: Bounds
}
export const unitKey = (r: Processed) =>
  r.axes.unit === 'mm' ? 'mm' : r.axes.unit === '相对单位' ? 'relative' : 'source'
const vector = (v?: { x: number; y: number; z: number }) => [v?.x, v?.y, v?.z]
export const frameFields = [
  'workbench_version',
  'reference',
  'support',
  'tilt_deg',
  'rms',
  'origin_x',
  'origin_y',
  'origin_z',
  'normal_x',
  'normal_y',
  'normal_z',
  'u_x',
  'u_y',
  'u_z',
  'v_x',
  'v_y',
  'v_z',
  'anchor_indices',
  'factor_x',
  'factor_y',
  'factor_z',
]
export function frameValues(r: Processed, c: Cloud) {
  const d = r.datum
  return [
    version,
    d?.source ?? 'none',
    d?.support,
    d?.tilt,
    d?.rms,
    ...vector(d?.center),
    ...vector(d?.normal),
    ...vector(d?.u),
    ...vector(d?.v),
    d?.picked.map(i => inputPoint(c, i)).join(' '),
    ...vector(r.axes),
  ]
}
/** Record the axes, transform, effective thresholds and source locations alongside each result. */
export function partsCSV(
  r: Processed,
  context: OutputContext,
  refined?: ReadonlyMap<number, Refinement>,
) {
  const { ds, settings: s, source: c, area } = context,
    d = r.datum,
    withRaw = !!refined?.size
  const header = [
    'region_id',
    'count',
    'unit',
    'length',
    'width',
    'height_delta',
    'z_span',
    'height_delta_trim5',
    'z_span_trim5',
    'z_min',
    'z_max',
    'z_mean',
    'hull_area',
    'angle_deg',
    'center_u',
    'center_v',
    'circle_diameter',
    'circle_center_u',
    'circle_center_v',
    'circle_rms',
    'first_column',
    'last_column',
    'first_scan_line',
    'last_scan_line',
    'touches_edge',
    'peak_index',
    'peak_frame',
    'peak_row',
    'peak_column',
    'peak_scan_line',
    'peak_input_x',
    'peak_input_y',
    'peak_input_z',
    ...frameFields,
    'input_points',
    'removed',
    'candidates',
    'small_regions',
    'omitted_regions',
    'sampling_step',
    'scope_first_column',
    'scope_last_column',
    'scope_first_scan_line',
    'scope_last_scan_line',
    'display_step',
    'display_pitch',
    'offset_lines',
    'missing_value',
    'minimum',
    'maximum',
    'spacing',
    'outlier_radius',
    'neighbors',
    'datum_tolerance',
    'direction',
    'threshold',
    'connectivity',
    'link_radius',
    'minimum_count',
  ]
  if (withRaw)
    header.push(
      'resolution',
      'preview_step',
      'preview_count',
      'matched_points',
      'foreign_points',
      'other_fragments',
      'missing_lines',
    )
  const g = evaluateParts(r, c.step, refined)
  if (g)
    header.push('metric', 'lower_limit', 'upper_limit', 'measured', 'outside_limit', 'verdict', 'review')
  const rows = r.parts.map(preview => {
    const raw = refined?.get(preview.id)
    const p = raw?.part ?? preview,
      areaUsed = raw?.area ?? area
    const actual = raw ?? r,
      o = actual.settings
    const shared = [
      ...frameValues(r, c),
      raw?.input ?? c.sampled,
      actual.removed,
      actual.candidate,
      actual.suppressed,
      actual.omitted,
      raw ? 1 : c.step,
      ...(c.origin
        ? [
            areaUsed.left,
            areaUsed.right - 1,
            areaUsed.top,
            areaUsed.bottom - 1,
            s.step,
            s.pitch,
            s.offset,
          ]
        : Array(7)),
      s.missing,
      s.floor,
      s.ceiling,
      actual.spacing,
      o.search,
      o.neighbors,
      d ? o.tolerance : null,
      o.direction,
      d ? o.offset : null,
      o.link,
      o.link === 'grid' ? null : o.radius,
      o.minimum,
      ...(withRaw
        ? [
            raw ? (ds.presets === 'demo' ? 'demo' : 'original') : 'preview',
            c.step,
            preview.count,
            raw?.matched,
            raw?.foreign,
            raw?.fragments,
            raw?.missingLines,
          ]
        : []),
    ]
    if (g && r.rule) {
      const count = r.rule.metric === 'count'
      const v = g.values[count ? 0 : p.id - 1]
      shared.push(
        r.rule.metric,
        r.rule.low,
        r.rule.high,
        Number.isFinite(v) ? v : null,
        Number(g.failed.includes(count ? 0 : p.id)),
        g.verdict,
        g.incomplete,
      )
    }
    const a = p.source,
      peak = p.peak,
      line = raw?.peak.line ?? c.origin?.[2 * peak + 1]
    const pos = line == null ? undefined : recordAt(ds, line, s.offset)
    return [
      p.id,
      p.count,
      unitKey(r),
      p.length,
      p.width,
      d ? p.height : null,
      p.high - p.low,
      d ? p.trimmedHeight : null,
      d ? null : p.trimmedHeight,
      p.low,
      p.high,
      p.mean,
      p.area,
      p.angle,
      p.cx,
      p.cy,
      p.circle?.diameter,
      p.circle?.x,
      p.circle?.y,
      p.circle?.rms,
      a?.left,
      a?.right,
      a?.first,
      a?.last,
      a ? Number(a.edge) : null,
      raw ? raw.peak.index : inputPoint(c, peak),
      pos?.frame,
      pos?.row,
      raw?.peak.col ?? c.origin?.[2 * peak],
      line,
      raw?.peak.x ?? c.xyz[3 * peak],
      raw?.peak.y ?? c.xyz[3 * peak + 1],
      raw?.peak.z ?? c.xyz[3 * peak + 2],
      ...shared,
    ].join(',')
  })
  return [header.join(','), ...rows, ''].join('\r\n')
}

export function processedPLY(v: Preview, context: OutputContext) {
  const { cloud, colors, ids, result: r, stage } = v
  const { source: c, settings: s, ds } = context
  const n = cloud.sampled
  const d = r.datum
  const transformed = stage === 'parts' || stage === 'level'
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment LineScan Workbench ' + stage,
    'comment workbench_version ' + version,
    'comment sampling_step ' + cloud.step,
    'comment coordinates ' + (transformed ? (d ? 'U V H' : 'X Y Z') : 'input XYZ'),
    'comment unit ' + (transformed ? unitKey(r) : 'source'),
    'comment region_id 0 = background or below the retention limit',
    'comment input_index ' + (c.origin ? 'sampled input cloud index' : 'decoded finite point index'),
    'comment factors_from_input ' + vector(r.axes).join(' '),
    'comment neighbors ' + r.settings.neighbors + ' radius ' + r.settings.search,
    'comment direction ' + r.settings.direction + ' threshold ' + r.settings.offset,
    ...(d
      ? [
          'comment datum_origin ' + vector(d.center).join(' '),
          'comment normal ' + vector(d.normal).join(' '),
          'comment u_axis ' + vector(d.u).join(' '),
          'comment v_axis ' + vector(d.v).join(' '),
        ]
      : []),
    ...(c.origin
      ? ['comment height_offset_lines ' + s.offset, 'comment input_line_pitch ' + s.pitch]
      : []),
    'element vertex ' + n,
    'property double x',
    'property double y',
    'property double z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'property uint region_id',
    c.pointOffset != null ? 'property double input_index' : 'property uint input_index',
    ...(stage === 'rejects' ? ['property uchar kept'] : []),
    ...(transformed
      ? ['property double input_x', 'property double input_y', 'property double input_z']
      : []),
    ...(c.origin
      ? [
          'property uint column',
          'property uint scan_line',
          'property uint height_frame',
          'property uint height_row',
        ]
      : []),
    'end_header',
    '',
  ].join('\n')
  const buffer = new ArrayBuffer(
    n *
      (35 +
        (c.pointOffset != null ? 4 : 0) +
        (transformed ? 24 : 0) +
        (c.origin ? 16 : 0) +
        (stage === 'rejects' ? 1 : 0)),
  )
  const data = new DataView(buffer)
  let offset = 0
  function point(xyz: Float64Array, i: number) {
    for (let j = 0; j < 3; j++) {
      data.setFloat64(offset, xyz[3 * i + j], true)
      offset += 8
    }
  }
  function uint(x: number) {
    data.setUint32(offset, x, true)
    offset += 4
  }
  for (let i = 0; i < n; i++) {
    const src = ids[i]
    point(cloud.xyz, i)
    for (let j = 0; j < 3; j++) data.setUint8(offset++, colors[3 * i + j])
    uint(Math.max(0, r.labels[src]))
    if (c.pointOffset != null) {
      data.setFloat64(offset, inputPoint(c, src), true)
      offset += 8
    } else uint(inputPoint(c, src))
    if (stage === 'rejects') data.setUint8(offset++, Number(r.labels[src] >= 0))
    if (transformed) point(c.xyz, src)
    if (c.origin) {
      const line = c.origin[2 * src + 1],
        pos = recordAt(ds, line, s.offset)
      uint(c.origin[2 * src])
      uint(line)
      uint(pos.frame)
      uint(pos.row)
    }
  }
  return new Blob([header, buffer], { type: 'application/octet-stream' })
}

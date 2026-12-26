import type { XYZ } from './geometry.ts'
import type { Result } from './dimensions.ts'
import type { Scale } from './scale.ts'
import { recordAt, type Dataset, type Options, type Scalar } from './model.ts'

export interface Mark {
  raw: XYZ
  channel: Scalar | 'points'
  col?: number
  line?: number
  index?: number
}
export function measurementCSV(
  tool: string,
  domain: string,
  result: Result,
  marks: Mark[],
  ds: Dataset,
  settings: Options,
  cal: Scale,
) {
  const header =
    'type,tool,view,metric,value,unit,point,source,frame,row,column,scan_line,display_index,x_input,y_input,z_input,column_mm,line_mm,x_mm,z_mm,xyz_mm,display_step,display_pitch,offset_lines,missing_value,minimum,maximum'
  const out = [header]
  const { step, pitch, offset, missing, floor, ceiling } = settings
  const opts = [
    cal.column,
    cal.pitch,
    cal.x,
    cal.z,
    cal.xyz,
    step,
    pitch,
    offset,
    missing,
    floor,
    ceiling,
  ]
  for (const m of result.readings)
    out.push(
      ['result', tool, domain, m.name, m.value, m.unit, ...Array(10).fill(null), ...opts].join(','),
    )
  marks.forEach(({ raw, channel, col, line, index }, i) => {
    const pos =
      line != null ? (ds.record ?? recordAt(ds, line, channel === 'height' ? offset : 0)) : undefined
    out.push(
      [
        'point',
        tool,
        domain,
        null,
        null,
        null,
        i + 1,
        channel,
        pos?.frame,
        pos?.row,
        col,
        ds.record?.scanLine ?? line,
        index,
        raw.x,
        raw.y,
        (domain !== 'grid' || tool === 'space' || tool === 'deltaZ') && Number.isFinite(raw.z)
          ? raw.z
          : null,
        ...opts,
      ].join(','),
    )
  })
  return out.join('\r\n') + '\r\n'
}

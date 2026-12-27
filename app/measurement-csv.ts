import type { XYZ } from './geometry.ts'
import type { Result } from './dimensions.ts'
import type { Scale } from './scale.ts'
import { inputPoint, recordAt, type Cloud, type Dataset, type Options, type Scalar } from './model.ts'
import type { Preview } from './process-view.ts'
import { frameFields, frameValues, unitKey } from './process-output.ts'
import { scanRecord, type ScanTrace } from './scan-vertices.ts'
import { original } from './cut.ts'
import { samplingError, displacement } from './motion.ts'

export interface Mark {
  record?: { frame: number; row: number }
  raw: XYZ
  channel: Scalar | 'points'
  col?: number
  line?: number
  index?: number
  inputIndex?: number
}
export function measurementCSV(
  tool: string,
  domain: string,
  result: Result,
  marks: Mark[],
  ds: Dataset,
  settings: Options,
  cal: Scale,
  processed?: { view: Preview; source: Cloud },
  trace?: ScanTrace,
) {
  let header =
    'type,tool,view,metric,value,unit,point,source,frame,row,column,scan_line,display_index,x_input,y_input,z_input,column_mm,line_mm,x_mm,z_mm,xyz_mm,display_step,display_pitch,offset_lines,missing_value,minimum,maximum'
  const shared: (number | string | undefined)[] = []
  if (processed) {
    const { view, source } = processed
    const transformed = view.stage === 'parts' || view.stage === 'level'
    const system = transformed
      ? view.result.datum
        ? 'UVH'
        : 'XYZ'
      : source.origin
        ? ds.paired || ds.axis
          ? 'x_line_z'
          : 'column_line_z'
        : 'input_xyz'
    header +=
      ',process_stage,coordinate_system,coordinate_unit,sampling_step,' +
      frameFields.join(',') +
      ',region_id,input_index,source_x,source_y,source_z'
    shared.push(
      view.stage,
      system,
      transformed ? unitKey(view.result) : source.origin ? 'mixed' : 'source',
      source.step,
      ...frameValues(view.result, source),
    )
  }
  const includeIndex = !processed && marks.some(m => m.inputIndex != null)
  if (includeIndex) header += ',input_index'
  const motion = ds.cut?.motion
  const provenanceFields =
    motion || trace
      ? [
          'source_scan_line',
          'source_column',
          'source_frame',
          'source_row',
          'source_encoder',
          'travel_mm',
          'sampling_error_mm',
        ]
      : []
  if (provenanceFields.length) header += ',' + provenanceFields.join(',')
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
    ...shared,
  ]
  for (const m of result.readings)
    out.push(
      [
        'result',
        tool,
        domain,
        m.name,
        m.value,
        m.unit,
        ...Array(10).fill(null),
        ...opts,
        ...(processed ? Array(5) : includeIndex ? [null] : []),
        ...Array(provenanceFields.length),
      ].join(','),
    )
  marks.forEach(({ raw, channel, col, line, index, record, inputIndex }, i) => {
    const pos =
      record ??
      (line != null ? (ds.record ?? recordAt(ds, line, channel === 'height' ? offset : 0)) : undefined)
    const provenance: number[] = []
    if (processed) {
      const { view, source } = processed
      const j = view.ids[index!]
      provenance.push(
        view.result.labels[j],
        inputPoint(source, j),
        source.xyz[3 * j],
        source.xyz[3 * j + 1],
        source.xyz[3 * j + 2],
      )
    }
    let source = Array(provenanceFields.length)
    if (trace && index != null) {
      const j = processed?.view.ids[index] ?? index
      const src = trace.pixels[2 * j + 1],
        pulse = trace.pulses[j]
      const rec = scanRecord(trace.basis, src)
      source = [
        src,
        trace.pixels[2 * j],
        rec.frame,
        rec.row,
        pulse,
        displacement(trace.basis, pulse),
        null,
      ]
    } else if (motion && ds.cut && line != null && col != null && Number.isFinite(motion.line[line])) {
      const rec = original(ds.cut, line, channel === 'height'),
        pulse = motion.pulse[line]
      source = [
        motion.line[line],
        ds.cut.box.left + col,
        rec.frame,
        rec.row,
        pulse,
        displacement(motion, pulse),
        samplingError(motion, pulse, ds.cut.box.top + line),
      ]
    }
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
        ...provenance,
        ...(includeIndex ? [inputIndex] : []),
        ...source,
      ].join(','),
    )
  })
  return out.join('\r\n') + '\r\n'
}

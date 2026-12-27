import { cell } from './csv.ts'
import type { XYZ } from './geometry.ts'
import type { Result } from './dimensions.ts'
import type { Scale } from './scale.ts'
import { inputPoint, recordAt, type Cloud, type Dataset, type Options, type Scalar } from './model.ts'
import type { Preview } from './process-view.ts'
import { frameFields, frameValues, unitKey } from './process-output.ts'
import type { ScanTrace } from './scan-vertices.ts'
import { acquired, acquiredPoint, sourceFields, sourceValues } from './provenance.ts'

export interface Mark {
  record?: { frame: number; row: number }
  acquisition?: import('./provenance.ts').Acquisition
  raw: XYZ
  channel: Scalar | 'points'
  col?: number
  line?: number
  index?: number
  inputIndex?: number
  intensity?: number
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
  if (result.assessment) {
    const { limit, minValid, status, note } = result.assessment
    header += ',flatness_limit_mm,min_valid_pct,decision,review_reason'
    shared.push(limit, minValid, status, cell(note))
  }
  if (processed) {
    const { view, source } = processed
    const transformed = view.stage === 'parts' || view.stage === 'level'
    const system = transformed
      ? view.result.datum
        ? 'UVH'
        : 'XYZ'
      : source.origin && !ds.coordinates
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
  const hasIntensity = !!ds.defaults?.intensity
  if (hasIntensity) header += ',intensity'
  const provenanceFields = ds.cut || trace ? sourceFields : []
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
        cell(m.name),
        m.value,
        cell(m.unit),
        ...Array(10).fill(null),
        ...opts,
        ...(processed ? Array(5) : includeIndex ? [null] : []),
        ...(hasIntensity ? [null] : []),
        ...Array(provenanceFields.length),
      ].join(','),
    )
  const contacts: Mark[] = (result.plane?.slab?.contacts ?? []).map(p => ({ ...p, channel: 'height' }))
  marks
    .concat(contacts)
    .forEach(({ raw, channel, col, line, index, record, inputIndex, acquisition, intensity }, i) => {
      const contact = i >= marks.length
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
      const source = provenanceFields.length
        ? sourceValues(
            acquisition ??
              (trace && index !== undefined
                ? acquiredPoint(trace, processed?.view.ids[index] ?? index)
                : ds.cut && line != null
                  ? acquired(ds.cut, line, channel === 'height' ? offset : undefined, col)
                  : undefined),
          )
        : []
      out.push(
        [
          contact ? (i === marks.length ? 'slab_low' : 'slab_high') : 'point',
          tool,
          domain,
          null,
          null,
          null,
          contact ? null : i + 1,
          channel,
          pos?.frame,
          pos?.row,
          col,
          ds.record?.scanLine ?? line,
          index,
          raw.x,
          raw.y,
          (contact || domain !== 'grid' || tool === 'space' || tool === 'deltaZ') &&
          Number.isFinite(raw.z)
            ? raw.z
            : null,
          ...opts,
          ...provenance,
          ...(includeIndex ? [inputIndex] : []),
          ...(hasIntensity ? [Number.isFinite(intensity) ? intensity : null] : []),
          ...source,
        ].join(','),
      )
    })
  return out.join('\r\n') + '\r\n'
}

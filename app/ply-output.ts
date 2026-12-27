import {
  type Cloud,
  type Dataset,
  type Options,
  type Points,
  version,
  measuredZ,
  inputPoint,
} from './model.ts'
import { PlyWriter, pixelFields, rangeFields, rgbFields } from './ply-writer.ts'
import { ScanPLY } from './scan-vertices.ts'

type OutputCloud = Pick<
  Cloud,
  'xyz' | 'step' | 'origin' | 'mesh' | 'sourceIds' | 'pointOffset' | 'trace' | 'intensity'
>
type Context = { ds: Dataset; settings: Options }
export function plyBlob(cloud: OutputCloud, colors?: Uint8Array, ws?: Context) {
  return writeCloud(cloud, colors, ws)
}
function writeCloud(cloud: OutputCloud, colors?: Uint8Array, ws?: Context, original?: Points) {
  const { xyz, origin } = cloud,
    n = xyz.length / 3
  if (cloud.trace) {
    const { basis, pixels, pulses } = cloud.trace
    const out = new ScanPLY(basis, !!colors, !!cloud.intensity)
    for (let i = 0; i < n; i++)
      out.add(
        xyz[3 * i],
        xyz[3 * i + 1],
        xyz[3 * i + 2],
        pixels[2 * i],
        pixels[2 * i + 1],
        pulses[i],
        colors,
        cloud.intensity?.[i],
      )
    return out.finish()
  }
  const source = origin && ws
  const paged = cloud.pointOffset != null
  const mesh = cloud.mesh,
    edits = mesh?.edits
  const header = [
    'comment LineScan Workbench - coordinates in source units',
    'comment workbench_version ' + version,
    source?.ds.coordinates
      ? 'comment x,y = measured coordinates, z = ' + (edits ? 'displayed height' : 'measured coordinate')
      : origin
        ? 'comment y = scan_line * line_pitch, z = ' + (edits ? 'displayed height' : 'measured value')
        : 'comment XYZ coordinates as imported',
    'comment sampling_step ' + cloud.step,
    ...(source
      ? [
          ...(source.ds.coordinates
            ? []
            : [
                'comment line_pitch ' +
                  source.settings.pitch +
                  ' (display parameter, no unit conversion)',
              ]),
          'comment height_offset_lines ' + source.settings.offset,
          'comment x = ' +
            (source.ds.paired || source.ds.axis
              ? 'measured coordinate'
              : 'column * ' + source.settings.step),
          'comment height_frame and height_row identify the range source, zero-based rows and columns',
        ]
      : []),
    ...(mesh?.recipe
      ? [
          'comment grid_jump ' +
            mesh.recipe.usedJump +
            ' max_column_gap ' +
            mesh.recipe.gap +
            ' smoothing ' +
            mesh.recipe.smooth,
        ]
      : []),
    ...(edits
      ? [
          'comment lsw_edit 0 measured, 1 smoothed, 2 inferred. lsw_original_z is the unmodified reading, invalid for inferred points',
        ]
      : []),
  ]
  const out = new PlyWriter(
    [
      ...(paged ? (['double input_index'] as const) : []),
      ...(colors ? rgbFields : []),
      ...(cloud.intensity ? (['double intensity'] as const) : []),
      ...(source ? rangeFields : origin ? pixelFields : []),
      ...(edits ? (['uchar lsw_edit', 'double lsw_original_z'] as const) : []),
    ],
    n,
  )
  for (let i = 0; i < n; i++) {
    const z = original ? measuredZ(original, i) : xyz[3 * i + 2]
    if (original && !Number.isFinite(z)) continue
    out.vertex(xyz[3 * i], xyz[3 * i + 1], z)
    if (paged) out.double(inputPoint(cloud, i))
    if (colors) out.rgb(colors, 3 * i)
    if (cloud.intensity) out.double(cloud.intensity[i])
    if (origin) out.source(origin, i, source?.ds, source?.settings.offset)
    if (edits) {
      out.byte(edits.codes[i])
      out.double(edits.raw[i])
    }
  }
  return out.finish(header, mesh?.faces)
}

export function originals(p: Points) {
  // Do not build a second full-size cloud to skip inferred vertices.
  const original = p.mesh?.edits ? p : undefined
  return writeCloud(
    {
      xyz: p.xyz,
      step: 1,
      pointOffset: p.pointOffset,
      sourceIds: p.sourceIds,
      trace: p.trace,
      intensity: p.intensity,
    },
    p.rgb,
    undefined,
    original,
  )
}

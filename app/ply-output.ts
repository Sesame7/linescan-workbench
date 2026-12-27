import {
  type Cloud,
  type Dataset,
  type Options,
  type Points,
  version,
  recordAt,
  measuredZ,
  inputPoint,
} from './model.ts'
import { ScanPLY } from './scan-vertices.ts'

export function plyBlob(
  cloud: Pick<Cloud, 'xyz' | 'step' | 'origin' | 'mesh' | 'sourceIds' | 'pointOffset' | 'trace'>,
  colors?: Uint8Array,
  ws?: { ds: Dataset; settings: Options },
) {
  const { xyz, origin } = cloud,
    n = xyz.length / 3
  if (cloud.trace) {
    const { basis, pixels, pulses } = cloud.trace
    const out = new ScanPLY(basis, !!colors)
    for (let i = 0; i < n; i++)
      out.add(
        xyz[3 * i],
        xyz[3 * i + 1],
        xyz[3 * i + 2],
        pixels[2 * i],
        pixels[2 * i + 1],
        pulses[i],
        colors,
      )
    return out.finish()
  }
  const source = origin && ws
  const paged = cloud.pointOffset != null
  const mesh = cloud.mesh,
    edits = mesh?.edits
  const header = [
    'ply',
    'format binary_little_endian 1.0',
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
    'element vertex ' + n,
    'property double x',
    'property double y',
    'property double z',
    ...(paged ? ['property double input_index'] : []),
    ...(colors ? ['property uchar red', 'property uchar green', 'property uchar blue'] : []),
    ...(origin ? ['property uint column', 'property uint scan_line'] : []),
    ...(source ? ['property uint height_frame', 'property uint height_row'] : []),
    ...(edits ? ['property uchar lsw_edit', 'property double lsw_original_z'] : []),
    ...(mesh ? ['element face ' + mesh.faces.length / 3, 'property list uchar int vertex_indices'] : []),
    'end_header',
    '',
  ].join('\n')
  const stride =
    24 + (paged ? 8 : 0) + (source ? 16 : origin ? 8 : 0) + (edits ? 9 : 0) + (colors ? 3 : 0)
  const bytes = new ArrayBuffer(n * stride + (mesh ? (13 * mesh.faces.length) / 3 : 0)),
    view = new DataView(bytes)
  let pos = 0
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      view.setFloat64(pos, xyz[i * 3 + j], true)
      pos += 8
    }
    if (paged) {
      view.setFloat64(pos, inputPoint(cloud, i), true)
      pos += 8
    }
    if (colors) for (let j = 0; j < 3; j++) view.setUint8(pos++, colors[i * 3 + j])
    if (origin) {
      view.setUint32(pos, origin[i * 2], true)
      view.setUint32(pos + 4, origin[i * 2 + 1], true)
      pos += 8
      if (source) {
        const r = recordAt(source.ds, origin[i * 2 + 1], source.settings.offset)
        view.setUint32(pos, r.frame, true)
        view.setUint32(pos + 4, r.row, true)
        pos += 8
      }
    }
    if (edits) {
      view.setUint8(pos++, edits.codes[i])
      view.setFloat64(pos, edits.raw[i], true)
      pos += 8
    }
  }
  if (mesh)
    for (let i = 0; i < mesh.faces.length; i += 3) {
      view.setUint8(pos++, 3)
      for (let j = 0; j < 3; j++) {
        view.setInt32(pos, mesh.faces[i + j], true)
        pos += 4
      }
    }
  return new Blob([header, bytes], { type: 'application/octet-stream' })
}

export function originals(p: Points) {
  if (!p.mesh?.edits)
    return plyBlob({ xyz: p.xyz, step: 1, pointOffset: p.pointOffset, trace: p.trace }, p.rgb)
  const n = p.xyz.length / 3 - p.mesh.edits.filled
  const xyz = new Float64Array(3 * n),
    rgb = p.rgb ? new Uint8Array(3 * n) : undefined
  let k = 0
  for (let i = 0; i < p.xyz.length; i += 3) {
    const z = measuredZ(p, i / 3)
    if (!Number.isFinite(z)) continue
    xyz[k] = p.xyz[i]
    xyz[k + 1] = p.xyz[i + 1]
    xyz[k + 2] = z
    if (rgb && p.rgb) for (let j = 0; j < 3; j++) rgb[k + j] = p.rgb[i + j]
    k += 3
  }
  return plyBlob({ xyz, step: 1 }, rgb)
}

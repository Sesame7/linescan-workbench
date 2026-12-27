import { rejection, version, type Dataset } from './model.ts'
import { csvBlob, row } from './csv.ts'
import { laserLayout, laserReview, reasons, type LaserResult } from './laser.ts'
import { asNpy } from './numeric.ts'
import { pack } from './pack.ts'
import { cutName } from './cut.ts'
import type { Progress } from './window.ts'
import { axisMap } from './laser-axis.ts'

export function laserCSV(ds: Dataset, r: LaserResult) {
  const { spec: s } = r
  const { start, count } = laserLayout(ds, s)
  const cal = s.calibration,
    v = cal?.verification
  const lines = [
    row([
      'camera_frame',
      'status',
      'valid',
      'total',
      'valid_percent',
      'multiple',
      'clipped',
      'peak_at_white',
      'center_at_mid_px',
      'angle_deg',
      'rms_px',
      'mean_width_px',
      'threshold',
      'axis',
      'first_index',
      'last_index',
      'zero_px',
      'depth_mm_per_px',
      'lateral_mm_per_px',
      'travel_mm_per_frame',
      'min_width_px',
      'max_width_px',
      'min_valid_percent',
      'workbench_version',
      ...(cal
        ? [
            'calibrated',
            'low_mm',
            'high_mm',
            'saturation',
            'no_calibration',
            'outside',
            'extrapolate',
            'check_mm',
            'check_count',
            'check_bias_mm',
            'check_rms_mm',
            'check_max_mm',
          ]
        : []),
    ]),
  ]
  for (const f of r.frames)
    lines.push(
      row([
        f.frame,
        laserReview(f, s, count) ? 'review' : 'ok',
        f.valid,
        count,
        (100 * f.valid) / count,
        f.ambiguous,
        f.clipped,
        f.saturated,
        f.center,
        f.angle,
        f.rms,
        f.width,
        f.level,
        s.vertical ? 'row' : 'column',
        start,
        start + count - 1,
        cal ? undefined : s.zero,
        s.depth,
        s.transverse,
        s.travel,
        s.minWidth,
        s.maxWidth,
        s.minValid,
        version,
        ...(cal
          ? [
              cal.valid,
              cal.axis.low,
              cal.axis.high,
              cal.saturation,
              f.uncalibrated,
              f.outside,
              !!s.extend,
              v?.z,
              v?.valid,
              v?.bias,
              v?.rms,
              v?.max,
            ]
          : []),
      ]),
    )
  return csvBlob(lines)
}
export function laserSectionCSV(ds: Dataset, r: LaserResult, index: number) {
  const f = r.frames[index],
    s = r.spec
  const { start, count } = laserLayout(ds, s)
  const map = s.calibration && axisMap(s.calibration.axis)
  const parts: BlobPart[] = [
    row([
      'camera_frame',
      'camera_column',
      'camera_row',
      'status',
      'peak',
      'width_px',
      'threshold',
      'displacement_px',
      'z_mm',
      'distance_from_roi_start_mm',
      'travel_from_start_mm',
    ]),
  ]
  for (let i = 0; i < count; i += 4096) {
    const rows = []
    for (let j = i; j < Math.min(count, i + 4096); j++) {
      const k = index * count + j
      const p = r.positions[k],
        d = p - (map ? map.position(j, 0) : s.zero)
      rows.push(
        row([
          f.frame,
          s.vertical ? p : j + start,
          s.vertical ? j + start : p,
          map && !r.flags[k] && !map.contains(j, p) ? '外推' : reasons[r.flags[k]],
          r.peaks[k],
          r.widths[k] || undefined,
          f.level,
          d,
          map ? map.height(j, p) : s.depth ? d * s.depth : undefined,
          s.transverse ? j * s.transverse : undefined,
          s.travel ? index * s.travel : undefined,
        ]),
      )
    }
    parts.push(rows.join(''))
  }
  return csvBlob(parts)
}

/** Single raster row per camera frame, with frame gaps and rejection flags.
 * Store either signed displacement or metric heights plus an invertible axis.
 * Extra native arrays retain rejected-peak evidence for other applications. */
export async function laserNPZ(ds: Dataset, r: LaserResult, progress?: Progress) {
  const { spec: s } = r
  const { first, start, count: w } = laserLayout(ds, s)
  const axis = s.calibration?.axis,
    map = axis && axisMap(axis)
  const h = r.frames.length,
    sign = axis?.sign ?? (s.depth && s.depth < 0 ? -1 : 1),
    z = axis ? 1 : s.depth ? Math.abs(s.depth) : undefined
  const settings = {
    offset: 0,
    pitch: 1,
    step: 1,
    scan: false,
    reverse: false,
    missing: null,
    floor: null,
    ceiling: null,
  }
  const scale = { column: s.transverse ?? undefined, pitch: s.travel ?? undefined, z }
  if (
    scale.column &&
    scale.pitch &&
    z &&
    Math.max(scale.column, scale.pitch) / z < 1e9 &&
    Math.min(scale.column, scale.pitch) / z > 0
  ) {
    settings.step = scale.column / z
    settings.pitch = scale.pitch / z
  }
  const header = {
    schema: axis ? 'linescan-workbench/cut-4' : 'linescan-workbench/cut-3',
    version,
    scale,
    settings,
    rejection,
    box: { left: start, right: start + w, top: 0, bottom: h },
    first,
    rows: 1,
    lag: 0,
    flippedX: false,
    inverted: false,
    alphaMax: 255,
    white: ds.imageWhite,
    laser: { zero: s.zero, vertical: s.vertical, sign, axis, extend: s.extend },
    parameters: axis ? { ...s, calibration: { ...s.calibration, axis: undefined } } : s,
    reasonNames: axis ? reasons : reasons.slice(0, 7),
  }
  const dims = [h, w]
  const flags = Uint8Array.from(r.flags, b =>
    b === 0 ? 0 : b === 1 ? rejection.absent : rejection.invalid,
  )
  const files: [string, Blob][] = [
    [cutName, asNpy(new TextEncoder().encode(JSON.stringify(header)))],
    [
      'height.npy',
      asNpy(
        Float64Array.from(r.positions, (p, i) => (map ? map.height(i % w, p) : (p - s.zero) * sign)),
        dims,
      ),
    ],
    ['image.npy', asNpy(r.peaks, dims)],
    ['laser_reason.npy', asNpy(r.flags, dims)],
    ['laser_width.npy', asNpy(Float64Array.from(r.widths), dims)],
    ['laser_threshold.npy', asNpy(Float64Array.from(r.frames, f => f.level ?? NaN))],
    ['column.npy', asNpy(Float64Array.from({ length: w }, (_, i) => start + i))],
    ['line.npy', asNpy(Float64Array.from({ length: h }, (_, i) => i))],
  ]
  const frame = asNpy(Float64Array.from(r.frames, f => f.frame))
  if (map) files.push(['laser_planes.npy', asNpy(map.pixels, [w, 2])])
  const row = asNpy(new Float64Array(h))
  const mask = asNpy(flags, dims)
  for (const label of ['image', 'height']) {
    const prefix = label === 'image' ? '' : 'height_'
    files.push([label + '_flags.npy', mask], [prefix + 'frame.npy', frame], [prefix + 'row.npy', row])
  }
  return pack(files, progress, 'application/octet-stream')
}

import { original, type Cut } from './cut.ts'
import { samplingError, displacement } from './motion.ts'
import { type ScanTrace, scanRecord } from './scan-vertices.ts'

export interface Acquisition {
  frame: number
  row?: number
  line?: number
  column?: number
  pulse?: number
  travel?: number
  error?: number
}

/** Keep result coordinates for navigation. The acquisition is a second,
 * independent address. A missing sample has no corresponding source. */
export function acquired(s: Cut, line: number, offset?: number, col?: number): Acquisition | undefined {
  const index = line + (offset ?? 0)
  if (!Number.isInteger(index) || index < 0 || index >= s.box.bottom - s.box.top) return
  const { frame, row } = original(s, index, offset !== undefined)
  if (!Number.isFinite(frame)) return
  const column = col === undefined ? undefined : col + s.box.left
  // A reconstructed point represents the centre of a light stripe. Its
  // camera coordinate along the stripe normal is not a single sensor row.
  if (s.laser) return s.laser.vertical ? { frame, row: column } : { frame, column }
  const m = s.motion
  if (!m) return { frame, row, column, line: index + s.box.top }
  const pulse = m.pulse[index]
  return {
    frame,
    row,
    column,
    line: m.line[index],
    pulse,
    travel: displacement(m, pulse),
    error: samplingError(m, pulse, s.box.top + index),
  }
}
export function acquiredPoint(t: ScanTrace, i: number): Acquisition {
  const line = t.pixels[2 * i + 1],
    pulse = t.pulses[i]
  return {
    ...scanRecord(t.basis, line),
    line,
    column: t.pixels[2 * i],
    pulse,
    travel: displacement(t.basis, pulse),
  }
}
export function sourceLabel(a?: Acquisition) {
  return a ? '源帧 ' + a.frame + (a.row === undefined ? '' : ' · 行 ' + a.row) : ''
}
export const sourceFields = [
  'source_scan_line',
  'source_column',
  'source_frame',
  'source_row',
  'source_encoder',
  'travel_mm',
  'sampling_error_mm',
]
export const sourceValues = (s?: Acquisition) => [
  s?.line,
  s?.column,
  s?.frame,
  s?.row,
  s?.pulse,
  s?.travel,
  s?.error,
]

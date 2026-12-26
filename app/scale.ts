import type { Dataset, Options } from './model.ts'

/** Explicit millimetres per source increment. Never infer physical units from the display. */
export interface Scale {
  column?: number
  pitch?: number
  x?: number
  z?: number
  xyz?: number
}
export interface Axes {
  x: number
  y: number
  z: number
  unit: 'px' | 'mm' | '相对单位' | '原始单位'
}
export function gridAxes(s: Scale): Axes {
  return s.column && s.pitch
    ? { x: s.column, y: s.pitch, z: 1, unit: 'mm' }
    : { x: 1, y: 1, z: 1, unit: 'px' }
}
/** Input X is the measured X when available, otherwise the column. Y is always the
 * logical scan line for raster sources, even when rendering a sampled cloud. */
export function spatialAxes(ds: Dataset, opt: Options, s: Scale): Axes {
  if (ds.kind === 'points') {
    const value = s.xyz ?? 1
    return { x: value, y: value, z: value, unit: s.xyz ? 'mm' : '原始单位' }
  }
  const measured = ds.paired || ds.axis
  const x = measured ? s.x : s.column
  return x && s.pitch && s.z
    ? { x, y: s.pitch, z: s.z, unit: 'mm' }
    : { x: measured ? 1 : opt.step, y: opt.pitch, z: 1, unit: '相对单位' }
}

/** makeCloud already applied the display pitches. Convert exactly once to measurement units. */
export function cloudAxes(ds: Dataset, opt: Options, s: Scale): Axes {
  const axes = spatialAxes(ds, opt, s)
  if (ds.kind === 'points') return axes
  return { ...axes, x: ds.paired || ds.axis ? axes.x : axes.x / opt.step, y: axes.y / opt.pitch }
}

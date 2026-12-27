import { check, type Dataset, type Options } from './model.ts'

/** Explicit millimetres per source increment. Never infer physical units from the display. */
export interface Scale {
  column?: number
  pitch?: number
  x?: number
  z?: number
  xyz?: number
}
/** A fitted length needs both axes in mm. Individual deltas keep their own units. */
export function profileUnits(
  name: string,
  numeric: boolean,
  measured: boolean | undefined,
  xs?: number,
  zs?: number,
) {
  const xu = xs ? 'mm' : measured ? '原始单位' : 'px'
  const zu = zs
    ? 'mm'
    : numeric
      ? '原始单位'
      : name === '灰度'
        ? ''
        : name === '有效率 (%)'
          ? '百分点'
          : name
  const unit = xs && zs ? 'mm' : measured ? '原始单位' : '相对单位'
  return { xu, zu, unit }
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
 * the logical scan line, except in an organized XYZ map with per-pixel Y. */
export function spatialAxes(ds: Dataset, opt: Pick<Options, 'step' | 'pitch'>, s: Scale): Axes {
  if (ds.coordinates)
    return s.x && s.z ? { x: s.x, y: s.x, z: s.z, unit: 'mm' } : { x: 1, y: 1, z: 1, unit: '原始单位' }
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
  if (ds.kind === 'points' || ds.coordinates) return axes
  return { ...axes, x: ds.paired || ds.axis ? axes.x : axes.x / opt.step, y: axes.y / opt.pitch }
}

export type Settings = Pick<
  Options,
  'reverse' | 'scan' | 'offset' | 'pitch' | 'step' | 'floor' | 'ceiling' | 'missing'
>
function filters({ reverse, scan, offset, pitch, step, floor, ceiling, missing }: Settings): Settings {
  return { reverse, scan, offset, pitch, step, floor, ceiling, missing }
}
export function intrinsicScale(ds?: Dataset): Scale {
  if (ds?.encoderScan) return { xyz: 1 }
  if (ds?.cut?.motion) return { pitch: ds.cut.motion.pitch }
  if (ds?.cut?.laser?.axis) return { z: 1 }
  return {}
}
export function checkedScale(value: Scale, ds?: Dataset) {
  check(value && typeof value === 'object' && !Array.isArray(value), '标定值无效')
  const keys = ['column', 'pitch', 'z', 'x', 'xyz'] as const
  const scale: Scale = {}
  for (const k of keys)
    if (Object.hasOwn(value, k)) {
      const n = value[k]!
      check(Number.isFinite(n) && n > 0 && n <= 1e9, '方案标定值无效')
      scale[k] = n
    }
  check(Object.keys(value).length === Object.keys(scale).length, '未知的标定轴')
  const fixed = intrinsicScale(ds)
  for (const k of keys)
    if (fixed[k] !== undefined) {
      check(
        scale[k] === undefined || scale[k] === fixed[k],
        k === 'xyz'
          ? '实测点云坐标已是毫米'
          : k === 'z'
            ? '两平面高度已是毫米，不能重复缩放'
            : '等距图的行距已由编码器确定',
      )
      scale[k] = fixed[k]
    }
  return scale
}
export function checkedSettings(
  value: Settings,
  ds: { defaults: { image?: unknown; height?: unknown }; cut?: Dataset['cut'] },
) {
  check(value && typeof value === 'object', '采集参数无效')
  const out = filters(value)
  const { reverse, scan, offset, pitch, step, floor, ceiling, missing } = out
  check(
    typeof reverse === 'boolean' &&
      typeof scan === 'boolean' &&
      Number.isSafeInteger(offset) &&
      Math.abs(offset) <= 1e6 &&
      (offset === 0 || (!ds.cut?.motion && ds.defaults.image && ds.defaults.height)) &&
      [pitch, step].every(n => Number.isFinite(n) && n > 0 && n < 1e9),
    '方案的采集参数无效',
  )
  check(
    [floor, ceiling, missing].every(n => n === null || Number.isFinite(n)) &&
      (floor === null || ceiling === null || floor <= ceiling),
    '方案的筛选范围无效',
  )
  return out
}

import { check, type Dataset } from './model.ts'
import type { Layout } from './raw.ts'
export function layout(ds: Dataset) {
  const { image, height } = ds.defaults
  return {
    cols: ds.cols,
    image: image?.type ?? null,
    height: height?.type ?? null,
    rgb: !!image?.rgb,
    paired: ds.paired,
    axis: ds.axis,
    ...(ds.coordinates && { coordinates: ds.coordinates }),
    points: ds.kind === 'points' ? ds.format : null,
    ordinate: ds.ordinate ?? null,
    preset: ds.reference ? 'reference' : ds.gauge ? 'gauge' : ds.strip ? 'strip' : ds.presets,
    raw: ds.raw ?? null,
    ...((ds.presets === 'in' || ds.presets === 'out') && { first: ds.first }),
  }
}
export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
export function compatible(a: ReturnType<typeof layout>, ds: Dataset, name = '方案') {
  check(object(a), '输入格式记录无效')
  const b = layout(ds)
  check(a.cols === b.cols, name + '列数与当前数据不符')
  check(
    a.paired === b.paired &&
      a.axis === b.axis &&
      a.coordinates === b.coordinates &&
      a.ordinate === b.ordinate &&
      a.rgb === b.rgb &&
      a.image === b.image &&
      a.height === b.height &&
      a.points === b.points,
    name + '的通道或数值格式与当前数据不符',
  )
  check(a.preset === b.preset, name + '所属的采集方向或样件类型不符')
  if (a.first !== undefined) check(a.first === ds.first, name + '的过车起始帧不符')
  if (b.raw) {
    const x = b.raw
    check(
      object(a.raw) && (Object.keys(x) as (keyof Layout)[]).every(k => x[k] === a.raw![k]),
      'RAW 布局与' + name + '不符，请重新打开数据',
    )
  } else check(a.raw === null, '此' + name + '需要 RAW 数据')
}

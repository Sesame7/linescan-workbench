import { check, type Raster } from './model.ts'

export const lineKeys = ['clock', 'encoder', 'counter'] as const
export const integerTypes = ['u2', 'i2', 'u4', 'i4', 'u8', 'i8'] as const
type Integer = (typeof integerTypes)[number]
export interface LineFields {
  little: boolean
  us: boolean
  clock?: { at: number; type: Integer }
  encoder?: { at: number; type: Integer }
  counter?: { at: number; type: Integer }
}
export function lineFields(v: LineFields, prefix: number, bytes: number, step: number) {
  check(
    v && typeof v.little === 'boolean' && typeof v.us === 'boolean' && (v.clock || v.encoder),
    '请设置时间戳或编码器',
  )
  const fields: LineFields = { little: v.little, us: v.us }
  const spans = [[prefix, prefix + bytes]]
  for (const key of lineKeys) {
    const field = v[key]
    if (field === undefined) continue
    check(field && integerTypes.includes(field.type), '行记录类型无效')
    const { at, type } = field
    const end = at + Number(type[1])
    check(Number.isSafeInteger(at) && at >= 0 && end <= step, '行记录超出每行字节范围')
    check(
      spans.every(([a, b]) => end <= a || at >= b),
      '行记录与像素或其他字段重叠',
    )
    spans.push([at, end])
    fields[key] = { at, type }
  }
  return fields
}
function integer(v: DataView, type: Integer, off: number, le: boolean) {
  switch (type) {
    case 'u2':
      return v.getUint16(off, le)
    case 'i2':
      return v.getInt16(off, le)
    case 'u4':
      return v.getUint32(off, le)
    case 'i4':
      return v.getInt32(off, le)
    default: {
      const value = Number(type === 'i8' ? v.getBigInt64(off, le) : v.getBigUint64(off, le))
      check(Number.isSafeInteger(value), '行记录超出可精确表示的整数范围')
      return value
    }
  }
}
export function readLineFields(
  bytes: ArrayBuffer,
  skip: number,
  step: number,
  rows: number,
  fields: LineFields,
) {
  const data = new DataView(bytes, skip)
  const out: NonNullable<Raster['acquisition']> = {}
  for (const key of lineKeys) {
    const field = fields[key]
    if (!field) continue
    const values = new Float64Array(rows)
    for (let i = 0; i < rows; i++)
      values[i] = integer(data, field.type, i * step + field.at, fields.little)
    out[key] = values
  }
  return out
}

import { check, version, type Dataset } from './model.ts'
import { checkedScale, intrinsicScale, type Scale } from './scale.ts'
import { compatible, layout, object } from './source-layout.ts'
import { axisList, standardLimit, validateStandard, type Standard, type Axis } from './standards.ts'

export const calibrationSchema = 'linescan-workbench/calibration-1'
export interface StandardBook {
  name: string
  rows: Standard[]
  tolerance: number | null
}
export const newBook = (): StandardBook => ({ name: '', rows: [], tolerance: null })
export function possibleAxes(ds: Dataset): Axis[] {
  if (ds.kind === 'points') return ds.encoderScan ? [] : ['xyz']
  const keys: Axis[] = ['column']
  if (ds.kind !== 'profile' && !ds.cut?.motion) keys.push('pitch')
  if (ds.axis || ds.paired) keys.push('x')
  if (ds.defaults.height && !ds.cut?.laser?.axis) keys.push('z')
  return keys
}
export function calibrationFile(ds: Dataset, book: StandardBook, values: Scale) {
  const { name, rows, tolerance } = book
  check(
    typeof name === 'string' && name.length <= 64 && !/[\x00-\x1f]/.test(name),
    '标定名称不超过 64 个字符',
  )
  check(Array.isArray(rows) && rows.length <= standardLimit, '标定记录无效或过多')
  check(
    tolerance === null || (Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= 1e9),
    '校验限差应为非负毫米数',
  )
  const keys = possibleAxes(ds)
  const scale = checkedScale(values, ds)
  check(
    axisList(scale).every(k => keys.includes(k) || intrinsicScale(ds)[k]),
    '存在当前数据不支持的标定轴',
  )
  check(rows.length || axisList(scale).length, '没有可保存的比例或标准件记录')
  return {
    schema: calibrationSchema,
    version,
    input: layout(ds),
    scale,
    book: { name: name.trim(), tolerance, rows: rows.map(r => validateStandard(r, keys)) },
  }
}
export function readCalibration(ds: Dataset, text: string) {
  check(text.length <= 65536, '标定文件不得超过 64 KiB')
  let doc
  try {
    doc = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('无法读取标定文件')
  }
  check(doc && doc.schema === calibrationSchema && object(doc.book), '标定文件格式或版本不兼容')
  compatible(doc.input, ds, '标定文件')
  return calibrationFile(ds, doc.book, doc.scale)
}

import { check, shape, mono, MAX_SAMPLES, type Decoded, type TextMode, type Raster } from './model.ts'
import { PointWriter } from './points.ts'
import { textPages } from './point-pages.ts'
import { MAX_POINTS } from './model.ts'
import { Faces } from './faces.ts'
import { along, sampleCount, pathScale, type SavedPath } from './transect.ts'
import { checkedScale, type Scale } from './scale.ts'

export function arrayAsTable(r: Raster, mode: TextMode): Decoded {
  if (r.channels !== 1) {
    check(mode !== 'xyz' && mode !== 'xz' && mode !== 'xyzi', '多通道数组请使用图像或 XYZ 坐标图布局')
    return r
  }
  const { width, height, data } = r
  if (mode === 'xz') {
    check(width === 2, 'XZ 数组需为 N × 2')
    return {
      ...mono(
        Float64Array.from({ length: height }, (_, i) => data[2 * i + 1]),
        height,
        1,
        'XZ · NPY',
      ),
      axis: Float64Array.from({ length: height }, (_, i) => data[2 * i]),
    }
  }
  if (mode === 'xyz' || mode === 'xyzi') {
    if (mode === 'xyzi') check(width === 4, 'XYZI 需要四列数据')
    else check(width === 3 || width === 6, '点云数组需为 N × 3 或 N × 6（含 RGB）')
    const writer = new PointWriter(mode === 'xyzi' ? 'XYZI · NPY' : 'XYZ · NPY', height)
    const intensity = mode === 'xyzi' ? new Float64Array(height) : undefined
    for (let i = 0; i < data.length; i += width) {
      if (width === 6)
        writer.add(data[i], data[i + 1], data[i + 2], data[i + 3], data[i + 4], data[i + 5])
      else {
        const at = writer.add(data[i], data[i + 1], data[i + 2])
        if (intensity && at >= 0) intensity[at] = data[i + 3]
      }
    }
    return writer.finish(undefined, intensity)
  }
  return r
}
function fields(row: string, sep: string) {
  if (sep === ' ') return row.trim().split(/\s+/)
  if (!row.includes('"')) return row.split(sep)
  const parts: string[] = []
  let quoted = false,
    s = ''
  for (let i = 0; i < row.length; i++) {
    const c = row[i]
    if (c === '"') {
      if (quoted && row[i + 1] === '"') {
        s += c
        i++
      } else quoted = !quoted
    } else if (c === sep && !quoted) {
      parts.push(s)
      s = ''
    } else s += c
  }
  check(!quoted, 'CSV 引号不成对')
  parts.push(s)
  return parts
}
function num(value: string | undefined): number {
  if (value == null || !value.trim()) return NaN
  const n = Number(value)
  if (Number.isFinite(n)) return n
  if (/^(?:na|nan|null|none|n\/a|[+-]?inf(?:inity)?|-|–|—)$/i.test(value.trim())) return NaN
  if (!Number.isNaN(n)) return NaN
  throw new Error('表格中含有非数值字段')
}
function headerTerm(s: string) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s[(].*$/, '')
}
function rowsAsXYZ(
  lines: string[],
  sep: string,
  header: string[],
  suffix: string,
  page = false,
  xyzi = false,
) {
  const writer = new PointWriter(suffix.toUpperCase(), Math.min(MAX_POINTS, lines.length), page)
  const match = (keys: string[], fallback = -1) => {
    const i = header.findIndex(x => keys.includes(x))
    return i < 0 ? fallback : i
  }
  const x = match(['x'], 0),
    y = match(['y'], 1),
    z = match(['z', 'height', 'range'], 2)
  const r = match(['red', 'r']),
    g = match(['green', 'g']),
    b = match(['blue', 'b'])
  const namedIntensity = match(['intensity', 'i'])
  const width = header.length || fields(lines[0], sep).length
  const explicit = xyzi || suffix === 'xyzi'
  const pts = !header.length && suffix === 'pts' && (width === 4 || width === 7)
  const column = namedIntensity >= 0 ? namedIntensity : explicit || pts ? 3 : -1
  if (explicit) check(width === 4 && new Set([x, y, z, column]).size === 4, 'XYZI 需要四列数据')
  const intensity = column >= 0 ? new Float64Array(Math.min(MAX_POINTS, lines.length)) : undefined
  for (let i = 0; i < lines.length; i++) {
    const cells = fields(lines[i], sep)
    if (cells.length < 3) throw new Error('第 ' + (i + 1) + ' 行缺少 XYZ 坐标')
    if (intensity) check(cells.length === width, '第 ' + (i + 1) + ' 行列数不一致')
    const rgb = header.length ? -1 : pts && width === 7 ? 4 : cells.length === 6 ? 3 : -1
    const hasColor = rgb >= 0 || (r >= 0 && g >= 0 && b >= 0)
    const slot = writer.add(
      num(cells[x]),
      num(cells[y]),
      num(cells[z]),
      hasColor ? num(cells[rgb >= 0 ? rgb : r]) : undefined,
      hasColor ? num(cells[rgb >= 0 ? rgb + 1 : g]) : undefined,
      hasColor ? num(cells[rgb >= 0 ? rgb + 2 : b]) : undefined,
    )
    if (intensity && slot >= 0) intensity[slot] = num(cells[column])
  }
  return writer.finish(undefined, intensity)
}
function profileTable(lines: string[], at: number) {
  const [h, w] = fields(lines[at + 2], ',')
    .slice(0, 2)
    .map(Number)
  shape(w, h)
  const header = fields(lines[at + 3], ',')
  const offset = header.findIndex(v => v.trim().toLowerCase() === 'axis') + 1
  check(
    offset && header.length === offset + w && lines.length >= at + 4 + h,
    'Profile 表头与数据长度不符',
  )
  const axis = Float64Array.from(header.slice(offset), num)
  const values = new Float64Array(w * h)
  const metadata = header.slice(0, offset - 1).map(s => s.trim().toLowerCase())
  const columns = ['frame', 'time', 'encoder'].map(k => metadata.indexOf(k))
  const [counter, clock, encoder] = columns.map(c => (c < 0 ? undefined : new Float64Array(h)))
  for (let row = 0; row < h; row++) {
    const cells = fields(lines[at + 4 + row], ',')
    check(
      cells.length === w + offset && cells[offset - 1].trim() === 'Z',
      'Profile 第 ' + (row + 1) + ' 行的 Z 列数不符',
    )
    if (counter) counter[row] = num(cells[columns[0]])
    if (clock) clock[row] = num(cells[columns[1]])
    if (encoder) encoder[row] = num(cells[columns[2]])
    for (let j = 0; j < w; j++) values[row * w + j] = num(cells[offset + j])
  }
  return {
    ...mono(values, w, h, 'Profile CSV'),
    axis,
    acquisition: counter || clock || encoder ? { counter, clock, encoder } : undefined,
  }
}
function savedPath(lines: string[], sep: string, ordinate: Raster['ordinate'], hasY: boolean): Raster {
  const n = lines.length
  shape(n, 1)
  const why = '剖线坐标或标定不一致'
  const site = (r: string[]) => ({ line: num(r[4]), col: num(r[3]) })
  const a = site(fields(lines[0], sep)),
    b = site(fields(lines[n - 1], sep))
  check(
    n >= 2 &&
      [a, b].every(
        p => Number.isSafeInteger(p.col) && p.col >= 0 && Number.isSafeInteger(p.line) && p.line >= 0,
      ) &&
      sampleCount({ a, b }) === n,
    why,
  )
  const v = new Float64Array(n),
    mask = new Uint8Array(n),
    axis = new Float64Array(n),
    sourceX = new Float64Array(n)
  const worldY = hasY ? new Float64Array(n) : undefined
  const path: SavedPath = { a, b, frame: new Float64Array(n), row: new Float64Array(n), scale: {} }
  const length = Math.hypot(b.col - a.col, b.line - a.line)
  let first = '',
    factor: number | undefined
  for (let i = 0; i < n; i++) {
    const r = fields(lines[i], sep)
    if (worldY) worldY[i] = num(r.pop())
    const point = along(path, i, n)
    check(r.length === 13 && num(r[0]) === i && num(r[3]) === point.col && num(r[4]) === point.line, why)
    const tail = r.slice(-3).join(',')
    if (!i) {
      first = tail
      const s: Scale = {}
      if (r[10]) s.column = num(r[10])
      if (r[11]) s.pitch = num(r[11])
      if (r[12]) s.z = num(r[12])
      path.scale = checkedScale(s)
      factor = pathScale(path, s)
    }
    path.frame[i] = num(r[1])
    path.row[i] = num(r[2])
    axis[i] = num(r[5])
    sourceX[i] = num(r[7])
    v[i] = num(r[8])
    const flag = num(r[9])
    check(
      first === tail &&
        Number.isSafeInteger(path.frame[i]) &&
        Number.isSafeInteger(path.row[i]) &&
        path.row[i] >= 0 &&
        Math.abs(axis[i] - (i * length) / (n - 1)) < 1e-7 &&
        (factor ? Math.abs(num(r[6]) - axis[i] * factor) < 1e-7 * Math.max(1, factor) : !r[6]) &&
        (flag === 0 || (flag === 1 && Number.isFinite(v[i]))),
      why,
    )
    mask[i] = flag
  }
  if (sourceX.some(Number.isFinite)) path.sourceX = sourceX
  return {
    ...mono(v, n, 1, '剖线 CSV'),
    mask,
    axis,
    ordinate,
    transect: path,
    ...(worldY && { worldY }),
  }
}
/** Recognize our exact analysis schemas. Numeric values excluded by the filter remain inspectable. */
function exportedCurve(lines: string[], sep: string, header: string[]): Raster | undefined {
  const names = header.join(',')
  const path = names.match(
    /^sample,frame,row,column,scan_line,projected_px,projected_mm,x,(gray|range|z),valid,column_mm,line_mm,z_mm(,y)?$/,
  )
  if (path) return savedPath(lines, sep, path[1] as Raster['ordinate'], !!path[2])
  const section = names.match(
    /^frame,row,column,(?:x,(?:y,)?)?(gray|range|z|coverage|mean),valid,scan_line$/,
  )
  const region = names.startsWith(
    'position,frame,row,column,value,valid_count,peak,first_column,last_column,first_scan_line,last_scan_line',
  )
  if (!section && !region) return
  const ordinate = (section?.[1] ??
    (header.includes('coverage_percent') ? 'coverage' : 'mean')) as NonNullable<Raster['ordinate']>
  const x = header.indexOf('x'),
    y = header.indexOf(section ? ordinate : ordinate === 'coverage' ? 'coverage_percent' : 'value')
  const flag = header.indexOf(section ? 'valid' : 'valid_count')
  const values = new Float64Array(lines.length),
    mask = new Uint8Array(lines.length)
  const axis = x < 0 ? undefined : new Float64Array(lines.length)
  const worldY = section && header.includes('y') ? new Float64Array(lines.length) : undefined
  let record: Raster['record']
  for (let i = 0; i < lines.length; i++) {
    const row = fields(lines[i], sep)
    check(row.length === header.length, '导出曲线的列数不符')
    if (section) {
      const frame = num(row[0]),
        line = num(row[1]),
        scanLine = num(row.at(-1))
      check([frame, line, scanLine].every(Number.isSafeInteger) && num(row[2]) === i, '剖面坐标不连续')
      record ??= { frame, row: line, scanLine }
      check(
        frame === record.frame && line === record.row && scanLine === record.scanLine,
        'CSV 中含有多个不同剖面',
      )
    } else check(num(row[0]) === i, '选区曲线位置不连续')
    values[i] = num(row[y])
    if (axis) axis[i] = num(row[x])
    if (worldY) worldY[i] = num(row[x + 1])
    mask[i] = (!section && ordinate === 'coverage') || num(row[flag]) > 0 ? 1 : 0
  }
  return {
    ...mono(values, values.length, 1, section ? '剖面 CSV' : '选区 CSV'),
    mask,
    ...(worldY && { worldY }),
    axis,
    ordinate,
    record,
  }
}
function tableShape(lines: string[]) {
  check(lines.length, '表格没有数值行')
  const sep = lines[0].includes(';')
    ? ';'
    : lines[0].includes('\t')
      ? '\t'
      : lines[0].includes(',')
        ? ','
        : ' '
  const first = fields(lines[0], sep)
  let header: string[] = []
  try {
    first.forEach(num)
  } catch {
    header = first.map(headerTerm)
    lines.shift()
  }
  return { header, sep }
}
function numericRows(text: string) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r\n?|\n/)
    .filter(row => row.trim() && !/^\s*(?:#|%|\/\/)/.test(row))
  return lines
}

export const textLimit = 128 * 1024 * 1024
export async function tablePages(file: Blob, suffix: string) {
  if (!['xyz', 'xyzi', 'xyzrgb', 'pts'].includes(suffix) || file.size < 6 * MAX_POINTS) return
  const data = new Uint8Array(await file.slice(0, 262144).arrayBuffer())
  const start = data[0] === 239 && data[1] === 187 && data[2] === 191 ? 3 : 0
  const head = new TextDecoder().decode(data)
  const lines = numericRows(head.slice(0, Math.max(head.lastIndexOf('\n'), head.lastIndexOf('\r'))))
  const count = suffix === 'pts' && /^\s*\d+\s*$/.test(lines[0]) ? Number(lines.shift()) : undefined
  if (count !== undefined && count <= MAX_POINTS && file.size <= textLimit) return
  const { sep, header } = tableShape(lines)
  const tableSkip = Number(count !== undefined) + Number(!!header.length)
  const pages = await textPages(file, { start, declared: count, tableSkip }, (bytes, n) => {
    const part = numericRows(new TextDecoder().decode(bytes))
    check(part.length === n, '点记录已截断或数量不符')
    return rowsAsXYZ(part, sep, header, suffix, true)
  })
  return file.size > textLimit || pages[0].total > MAX_POINTS ? pages : undefined
}

export function textData(text: string, suffix: string, mode: TextMode = 'auto'): Decoded {
  check(!text.slice(0, 4096).includes('\0'), '该文件并非 UTF-8 数值文本')
  const lines = numericRows(text)
  check(lines.length, '没有找到数值行')
  if (suffix === 'obj') {
    const writer = new PointWriter('OBJ')
    const faces = new Faces()
    let count = 0
    for (const s of lines) {
      if (/^\s*f\s/.test(s)) {
        const row = s.split('#')[0].trim().split(/\s+/).slice(1)
        faces.add(
          row.map(k => {
            const id = Number(k.split('/')[0])
            return id < 0 ? count + id : id - 1
          }),
        )
        continue
      }
      if (!/^\s*v\s/.test(s)) continue
      count++
      const row = s.trim().split(/\s+/)
      if (row.length >= 7)
        writer.add(
          num(row[1]),
          num(row[2]),
          num(row[3]),
          num(row[4]) * 255,
          num(row[5]) * 255,
          num(row[6]) * 255,
        )
      else writer.add(num(row[1]), num(row[2]), num(row[3]))
    }
    return faces.attach(writer.finish())
  }
  const at = lines.findIndex(s => s.trim() === 'Profile')
  if (at >= 0 && lines[at + 3] && /,Axis,/i.test(lines[at + 3])) return profileTable(lines, at)
  if (suffix === 'pts' && /^\s*\d+\s*$/.test(lines[0])) {
    check(Number(lines.shift()) === lines.length, 'PTS 点数与声明不符')
    check(lines.length, '没有找到点')
  }
  const { header, sep } = tableShape(lines)
  check(lines.length, '表格没有数值行')
  const row0 = fields(lines[0], sep)
  const w = row0.length,
    h = lines.length
  check(w > 0 && w * h <= MAX_SAMPLES, '表格超出单次读取上限')
  const hasX = header.includes('x'),
    hasY = header.includes('y'),
    hasZ = header.some(s => ['z', 'height', 'range'].includes(s))
  const automatic = mode === 'auto'
  if (automatic) {
    const exported = exportedCurve(lines, sep, header)
    if (exported) return exported
    if (
      ['xyz', 'xyzi', 'xyzrgb', 'pts'].includes(suffix) ||
      (hasX && hasY && hasZ) ||
      (!header.length && w === 3 && h > 3)
    )
      mode = 'xyz'
    else if ((hasX && hasZ) || (!header.length && w === 2 && h >= 2)) mode = 'xz'
    else mode = 'matrix'
  }
  if (mode === 'xyz' || mode === 'xyzi')
    return rowsAsXYZ(lines, sep, header, suffix, false, mode === 'xyzi')
  if (mode === 'xz') {
    check(w >= 2, 'XZ 截面至少需要两列')
    const axis = new Float64Array(h),
      values = new Float64Array(h)
    const ix = hasX ? header.indexOf('x') : 0,
      iz = hasZ ? header.findIndex(s => ['z', 'height', 'range'].includes(s)) : 1
    for (let i = 0; i < h; i++) {
      const row = fields(lines[i], sep)
      check(row.length === w, '第 ' + (i + 1) + ' 行列数不一致')
      axis[i] = num(row[ix])
      values[i] = num(row[iz])
    }
    return { ...mono(values, h, 1, 'XZ · ' + suffix.toUpperCase()), axis }
  }
  // Several instruments export a single profile as two rows, first X then Z.
  if (automatic && mode === 'matrix' && !header.length && h === 2 && w > 8) {
    const axis = Float64Array.from(row0, num)
    const sign = Math.sign(axis[1] - axis[0])
    if (sign && axis.every((n, i) => !i || sign * (n - axis[i - 1]) > 0)) {
      const values = Float64Array.from(fields(lines[1], sep), num)
      return { ...mono(values, w, 1, 'XZ · ' + suffix.toUpperCase()), axis }
    }
  }
  shape(w, h)
  const values = new Float64Array(w * h)
  for (let i = 0; i < h; i++) {
    const row = fields(lines[i], sep)
    check(row.length === w, '第 ' + (i + 1) + ' 行列数不一致')
    for (let j = 0; j < w; j++) values[w * i + j] = num(row[j])
  }
  check(values.some(Number.isFinite), '没有可读取的有效数值')
  return mono(values, w, h, '矩阵 · ' + suffix.toUpperCase())
}

import {
  MAX_FILE,
  MAX_POINTS,
  check,
  clamp,
  type Decoded,
  type MapMode,
  type PointGrid,
  type Points,
  type Raster,
  type TextMode,
  type Triangles,
} from './model.ts'
import { coordinateMap, mapMode } from './coordinate-map.ts'
import { fixedPages, textPages } from './point-pages.ts'
import { displacement } from './motion.ts'
import { Faces } from './faces.ts'
import {
  scanTag,
  scanBasis,
  scanRecord,
  vertexLimit,
  type ScanBasis,
  type ScanTrace,
} from './scan-vertices.ts'

function putColor(data: Uint8Array, off: number, r: number, g: number, b: number) {
  data[off] = clamp(Math.round(r), 0, 255)
  data[off + 1] = clamp(Math.round(g), 0, 255)
  data[off + 2] = clamp(Math.round(b), 0, 255)
}

export class PointWriter {
  private values: Float64Array
  private colors?: Uint8Array
  private count = 0
  private skipped = 0
  private format: string
  private page: boolean
  private ids?: Uint32Array
  constructor(format: string, expected = 2048, page = false) {
    this.page = page
    check(
      Number.isSafeInteger(expected) && expected > 0 && expected <= MAX_POINTS,
      '点数必须在 1 到 600 万之间',
    )
    this.format = format
    this.values = new Float64Array(expected * 3)
  }
  /** Return the compacted slot so optional sensor channels share the exact same point mask. */
  add(x: number, y: number, z: number, r?: number, g?: number, b?: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      if (this.page && !this.ids) {
        // Allocate the map only when a skipped record breaks sequential numbering.
        this.ids = new Uint32Array(this.values.length / 3)
        for (let i = 0; i < this.count; i++) this.ids[i] = i
      }
      this.skipped++
      return -1
    }
    const off = this.count * 3
    if (off === this.values.length) {
      check(this.count < MAX_POINTS, '点云超过 600 万点，请分段打开')
      const next = new Float64Array(Math.min(this.count * 2, MAX_POINTS) * 3)
      next.set(this.values)
      this.values = next
      if (this.colors) {
        const newColors = new Uint8Array(next.length)
        newColors.set(this.colors)
        this.colors = newColors
      }
    }
    this.values[off] = x
    this.values[off + 1] = y
    this.values[off + 2] = z
    if (r !== undefined && g !== undefined && b !== undefined && Number.isFinite(r + g + b)) {
      this.colors ??= new Uint8Array(this.values.length)
      putColor(this.colors, off, r, g, b)
    }
    if (this.ids) this.ids[this.count] = this.count + this.skipped
    return this.count++
  }
  finish(note?: string, intensity?: Points['intensity']): Points {
    check(this.count > 0, '没有可用的三维坐标')
    const len = this.count * 3
    return {
      kind: 'points',
      xyz: this.values.subarray(0, len),
      rgb: this.colors?.subarray(0, len),
      ...(intensity && { intensity: intensity.subarray(0, this.count) }),
      format: this.format,
      total: this.count + this.skipped,
      rejected: this.skipped,
      ...(this.ids && { sourceIds: this.ids.subarray(0, this.count) }),
      note,
    }
  }
}
type Field = { name: string; type: string; size: number; count: number; byte: number; col: number }
const plyTypes: Record<string, string> = {
  char: 'i1',
  int8: 'i1',
  uchar: 'u1',
  uint8: 'u1',
  short: 'i2',
  int16: 'i2',
  ushort: 'u2',
  uint16: 'u2',
  int: 'i4',
  int32: 'i4',
  uint: 'u4',
  uint32: 'u4',
  float: 'f4',
  float32: 'f4',
  double: 'f8',
  float64: 'f8',
}
function head(data: ArrayBuffer, stop: RegExp) {
  const bytes = new Uint8Array(data, 0, Math.min(data.byteLength, 262144))
  const text = new TextDecoder('latin1').decode(bytes),
    m = stop.exec(text)
  check(m, '点云头部不完整')
  const start = m.index + m[0].length
  const lines = text
    .slice(0, start)
    .trim()
    .split(/\r?\n/)
    .map(s => s.trim().toLowerCase().split(/\s+/))
  return { lines, start }
}
function read(v: DataView, p: number, type: string, little: boolean) {
  switch (type) {
    case 'u1':
      return v.getUint8(p)
    case 'i1':
      return v.getInt8(p)
    case 'u2':
      return v.getUint16(p, little)
    case 'i2':
      return v.getInt16(p, little)
    case 'u4':
      return v.getUint32(p, little)
    case 'i4':
      return v.getInt32(p, little)
    case 'f4':
      return v.getFloat32(p, little)
    case 'f8':
      return v.getFloat64(p, little)
    default:
      throw new Error('点属性类型不支持')
  }
}
function unpackPCD(buffer: ArrayBuffer, start: number, length: number) {
  const view = new DataView(buffer, start)
  check(
    length <= 256 * 1024 * 1024 && view.byteLength >= 8 && view.getUint32(4, true) === length,
    '压缩点云大小不符',
  )
  const packed = view.getUint32(0, true)
  check(packed <= view.byteLength - 8, 'PCD 压缩数据不完整')
  const src = new Uint8Array(buffer, start + 8, packed),
    out = new Uint8Array(length)
  let i = 0,
    j = 0
  while (i < packed) {
    const code = src[i++]
    if (code < 32) {
      const n = code + 1
      check(i + n <= packed && j + n <= length, 'PCD 压缩段越界')
      out.set(src.subarray(i, i + n), j)
      i += n
      j += n
    } else {
      let n = code >> 5
      if (n === 7) n += src[i++]
      n += 2
      let ref = j - ((code & 31) << 8) - 1 - src[i++]
      check(ref >= 0 && i <= packed && j + n <= length, 'PCD 压缩引用有误')
      while (n-- > 0) out[j++] = out[ref++]
    }
  }
  check(j === length, 'PCD 压缩数据已截断')
  return new DataView(out.buffer)
}
interface Description {
  organized?: PointGrid
  kind: 'PLY' | 'PCD'
  start: number
  format: string
  fields: Field[]
  count: number
  note?: string
  lists?: { total: number; size: string; index: string }
  basis?: ScanBasis
}
function recordSize(fields: Field[]) {
  check(fields.length > 0 && fields.length < 1024, '点属性表异常')
  const f = fields.at(-1)!
  return f.byte + f.size * f.count
}
function vertices(data: ArrayBuffer, header: Description, page?: boolean): Points
function vertices(data: ArrayBuffer, header: Description, page: false, mode: MapMode): Raster
function vertices(
  data: ArrayBuffer,
  { kind, start, format, fields, count: n, note, lists, basis, organized }: Description,
  page = false,
  mode?: MapMode,
): Decoded {
  const last = fields.at(-1)!,
    stride = recordSize(fields)
  const field = (...names: string[]) => fields.find(f => names.includes(f.name))
  const x = field('x'),
    y = field('y'),
    z = field('z')
  check(x && y && z, '点云缺少 X、Y 或 Z')
  const red = field('red', 'r', 'diffuse_red'),
    green = field('green', 'g', 'diffuse_green'),
    blue = field('blue', 'b', 'diffuse_blue')
  const packed = field('rgb', 'rgba')
  if (mode) check(organized && n <= MAX_POINTS, '需要具有完整行列尺寸的非分段 PCD')
  const types = [x, y, z].map(f => f.size * 8 + f.type[0].toUpperCase())
  const encoding = types.every(t => t === types[0]) ? types[0] : types.join('/')
  const map =
    mode && organized
      ? coordinateMap(organized.width, organized.height, mode, kind + ' · ' + encoding)
      : undefined
  let colors: Uint8Array | undefined
  const visible = map && kind === 'PCD' && packed ? field('lsw_image_valid') : undefined
  const imageMask = visible ? new Uint8Array(n) : undefined
  const writer = map ? undefined : new PointWriter(kind, n, page)
  const strength = field('intensity')
  const intensity =
    strength?.count === 1 && !(map && (packed || (red && green && blue)))
      ? new Float64Array(n)
      : undefined
  const code = kind === 'PLY' ? field('lsw_edit') : undefined,
    raw = field('lsw_original_z')
  let edits: Triangles['edits']
  if (code) {
    check(raw && lists, '含处理值的网格缺少原始值或面索引')
    edits = { raw: new Float64Array(n), codes: new Uint8Array(n), filled: 0, smoothed: 0 }
  }
  const buf = new DataView(new ArrayBuffer(4))
  const little = format !== 'binary_big_endian'
  const planar = format === 'binary_compressed'
  const text = format === 'ascii'
  check(
    text || planar || ['binary', 'binary_big_endian', 'binary_little_endian'].includes(format),
    '不支持的点云数据格式',
  )
  const view = planar ? unpackPCD(data, start, stride * n) : new DataView(data, start)
  check(text || view.byteLength >= stride * n, '二进制点云已截断')
  const ascii = text
    ? new TextDecoder().decode(new Uint8Array(data, start)).replace(/\r(?!\n)/g, '\n')
    : ''
  let from = 0,
    row: string[] = []
  let i = 0
  const at = (f: Field) => (planar ? f.byte * n + f.size * f.count * i : i * stride + f.byte)
  const get = (f: Field) => (text ? Number(row[f.col]) : read(view, at(f), f.type, little))
  let trace: ScanTrace | undefined
  let storeSource: (() => void) | undefined
  if (basis) {
    const issue = '编码器点云的源行或行程不一致'
    const column = field('column'),
      scan = field('scan_line'),
      frame = field('height_frame'),
      within = field('height_row'),
      count = field('source_encoder')
    check(n <= vertexLimit && !lists && !code && column && scan && frame && within && count, issue)
    const pixels = new Uint32Array(2 * n),
      pulses = new Float64Array(n)
    trace = { basis, pixels, pulses }
    storeSource = () => {
      const col = get(column),
        line = get(scan),
        pulse = get(count)
      const rec = scanRecord(basis, line)
      const at = displacement(basis, pulse)
      check(
        Number.isSafeInteger(col) &&
          col >= 0 &&
          col < 1e6 &&
          Number.isSafeInteger(line) &&
          line >= 0 &&
          line < 1e6 &&
          Number.isSafeInteger(pulse) &&
          Number.isSafeInteger(pulse - basis.origin) &&
          at >= 0 &&
          at < 1e12 &&
          get(y) === at &&
          rec.frame >= 0 &&
          get(frame) === rec.frame &&
          get(within) === rec.row,
        issue,
      )
      if (i > 0) {
        const previous = pixels[2 * i - 1]
        check(
          line === previous
            ? pulse === pulses[i - 1] && col > pixels[2 * i - 2]
            : line > previous && (pulse - pulses[i - 1]) * basis.sign > 0,
          issue,
        )
      }
      pixels[2 * i] = col
      pixels[2 * i + 1] = line
      pulses[i] = pulse
    }
  }
  for (; i < n; i++) {
    if (text) {
      let str = ''
      while (!str && from < ascii.length) {
        const next = ascii.indexOf('\n', from),
          end = next < 0 ? ascii.length : next
        str = ascii.slice(from, end).trim()
        from = end + 1
        if (str.startsWith('#')) str = ''
      }
      row = str.split(/\s+/)
      check(row.length >= last.col + last.count, '点云第 ' + (i + 1) + ' 行列数不足')
    }
    let r, g, b
    if (red && green && blue) {
      r = get(red)
      g = get(green)
      b = get(blue)
      const scale = red.type === 'u2' ? 1 / 257 : red.type.startsWith('f') ? 255 : 1
      r *= scale
      g *= scale
      b *= scale
    } else if (packed) {
      let rgb
      if (!text && packed.size === 4) rgb = view.getUint32(at(packed), little)
      else if (packed.type === 'f4') {
        buf.setFloat32(0, get(packed))
        rgb = buf.getUint32(0)
      } else rgb = get(packed)
      r = (rgb >>> 16) & 255
      g = (rgb >>> 8) & 255
      b = rgb & 255
    }
    if (edits) {
      const state = get(code!),
        value = get(raw!)
      check(
        (state === 0 || state === 1 || state === 2) &&
          (state === 2 || Number.isFinite(value)) &&
          (state !== 0 || get(z) === value),
        '网格原值与处理标记不一致',
      )
      edits.codes[i] = state
      edits.raw[i] = value
      if (state === 1) edits.smoothed++
      if (state === 2) edits.filled++
    }
    storeSource?.()
    const slot = map ? i : writer!.add(get(x), get(y), get(z), r, g, b)
    if (intensity && slot >= 0) intensity[slot] = get(strength!)
    if (map) {
      map.set(i, get(x), get(y), get(z))
      if (visible && imageMask) imageMask[i] = get(visible) === 1 ? 1 : 0
      if (r !== undefined && g !== undefined && b !== undefined && Number.isFinite(r + g + b)) {
        colors ??= new Uint8Array(n * 3)
        putColor(colors, i * 3, r, g, b)
      }
    }
  }
  if (map) {
    const grid = map.raster
    grid.organized = organized
    if (colors)
      grid.embeddedImage = {
        kind: 'raster',
        width: grid.width,
        height: grid.height,
        channels: 3,
        mode: 'image',
        format: 'PCD · RGB',
        data: colors,
        ...(imageMask && { mask: imageMask }),
      }
    else if (intensity && strength)
      grid.embeddedImage = {
        kind: 'raster',
        width: grid.width,
        height: grid.height,
        channels: 1,
        mode: 'image',
        format: 'PCD · ' + strength.size * 8 + strength.type[0].toUpperCase() + ' · I',
        data: intensity,
      }
    return grid
  }
  const points = writer!.finish(note, intensity)
  if (organized && !page) points.organized = organized
  if (trace) {
    check(!points.rejected, '编码器点云含有无效坐标')
    points.trace = trace
    points.format = 'PLY · 编码器 mm'
  }
  if (!lists) return points
  const faces = new Faces(lists.total)
  let ptr = stride * n
  const take = (type: string) => {
    check(ptr + Number(type[1]) <= view.byteLength, '二进制网格面已截断')
    const v = read(view, ptr, type, little)
    ptr += Number(type[1])
    return v
  }
  for (let j = 0; j < lists.total; j++) {
    if (text) {
      check(from < ascii.length, '网格面已截断')
      const next = ascii.indexOf('\n', from)
      const row = ascii
        .slice(from, next < 0 ? ascii.length : next)
        .trim()
        .split(/\s+/)
        .map(Number)
      from = next < 0 ? ascii.length : next + 1
      check(row.length === row[0] + 1, '网格面的顶点数不符')
      faces.add(row.slice(1))
    } else {
      const count = take(lists.size)
      check(count >= 0 && count <= 65535, '网格面的顶点数无效')
      const ids = []
      for (let k = 0; k < count; k++) ids.push(take(lists.index))
      faces.add(ids)
    }
  }
  return faces.attach(points, edits)
}
function layout() {
  const fields: Field[] = []
  let byte = 0,
    col = 0
  const add = (name: string, type: string, count = 1) => {
    check(
      !!name &&
        /^(?:[iu][124]|f[48])$/.test(type) &&
        Number.isSafeInteger(count) &&
        count > 0 &&
        count <= 65536,
      '不支持该点属性类型',
    )
    const size = Number(type[1])
    fields.push({ name, type, size, count, byte, col })
    byte += size * count
    col += count
  }
  return { fields, add }
}
function plyHeader(data: ArrayBuffer): Description {
  const { lines, start } = head(data, /^end_header[ \t]*\r?\n/im)
  const { fields, add } = layout()
  const format = lines.find(x => x[0] === 'format')?.[1]
  const tags = lines.filter(line => line[0] === 'comment' && line[1] === scanTag)
  check(tags.length <= 1, '编码器点云的坐标定义重复')
  check(lines[0][0] === 'ply' && format, 'PLY 文件头无效')
  let isVertex = false,
    count = 0,
    faces = false
  for (const [key, a, b] of lines) {
    if (key === 'element') {
      isVertex = a === 'vertex'
      if (isVertex) {
        check(!count && Number.isSafeInteger(Number(b)) && Number(b) > 0, 'PLY 文件头无效')
        count = Number(b)
      } else if (Number(b) > 0) {
        check(count, '请将顶点置于 PLY 数据首段')
        faces = true
      }
    }
    if (isVertex && key === 'property') add(b, plyTypes[a])
  }
  const elements = lines.filter(s => s[0] === 'element')
  const face = elements[1]
  const total = Number(face?.[2])
  const props = lines.slice(lines.indexOf(face) + 1).filter(s => s[0] === 'property')
  const prop = props[0]
  const lists =
    face?.[1] === 'face' &&
    Number.isSafeInteger(total) &&
    total > 0 &&
    total <= 4000000 &&
    props.length === 1 &&
    prop[1] === 'list' &&
    ['vertex_indices', 'vertex_index'].includes(prop[4]) &&
    /^[ui][124]$/.test(plyTypes[prop[2]]) &&
    /^[ui][124]$/.test(plyTypes[prop[3]])
      ? { total, size: plyTypes[prop[2]], index: plyTypes[prop[3]] }
      : undefined
  return {
    kind: 'PLY',
    start,
    format,
    fields,
    count,
    note: faces && !lists ? '仅显示顶点，未加载网格面' : undefined,
    lists,
    basis: tags.length ? scanBasis(tags[0].slice(2)) : undefined,
  }
}
function pcdHeader(data: ArrayBuffer): Description {
  const { lines, start } = head(data, /^DATA[ \t]+\w+[ \t]*\r?\n/im)
  const h = Object.fromEntries(lines.map(([key, ...rest]) => [key, rest]))
  const fields = h.fields || h.field
  check(fields && h.type && h.size && h.data, 'PCD 文件头缺少必要字段')
  const width = Number(h.width?.[0]),
    height = Number(h.height?.[0] ?? 1)
  const n = Number(h.points?.[0] ?? width * height)
  const organized =
    Number.isSafeInteger(width) &&
    width > 0 &&
    width <= 1e6 &&
    Number.isSafeInteger(height) &&
    height > 1 &&
    height <= 1e6 &&
    width * height === n
      ? { width, height }
      : undefined
  const result = layout()
  fields.forEach((name: string, i: number) =>
    result.add(name, h.type[i] + h.size[i], Number(h.count?.[i] ?? 1)),
  )
  return {
    kind: 'PCD',
    start,
    format: h.data[0],
    fields: result.fields,
    count: n,
    organized,
    note: height > 1 && !organized ? 'PCD 行列尺寸不一致，仅显示独立点云' : undefined,
  }
}
export const ply = (data: ArrayBuffer) => vertices(data, plyHeader(data))
export function pcd(data: ArrayBuffer, mode: TextMode = 'auto') {
  const header = pcdHeader(data)
  return mapMode(mode) ? vertices(data, header, false, mode) : vertices(data, header)
}

/** Read the header once, without allocating storage for the full cloud. */
export async function pointPages(file: Blob, suffix: string) {
  if ((suffix !== 'ply' && suffix !== 'pcd') || file.size <= MAX_POINTS * 3) return
  const bytes = await file.slice(0, 262144).arrayBuffer()
  const header = suffix === 'ply' ? plyHeader(bytes) : pcdHeader(bytes)
  if (header.count <= MAX_POINTS && file.size <= MAX_FILE) return
  const { start, count, format, fields } = header
  check(
    !header.basis && !fields.some(f => f.name === 'lsw_edit'),
    '带原始测量标记的网格或编码器点云不能分段读取',
  )
  const decode = (part: ArrayBuffer, n: number) =>
    vertices(
      part,
      {
        ...header,
        count: n,
        start: 0,
        lists: undefined,
        note: header.lists ? '仅显示顶点，未加载网格面' : header.note,
      },
      true,
    )
  if (format === 'ascii')
    return textPages(file, { start, declared: count, tail: !!(header.lists || header.note) }, decode)
  check(
    header.kind === 'PLY'
      ? ['binary_little_endian', 'binary_big_endian'].includes(format)
      : format === 'binary',
    '大型 PCD 暂不支持压缩记录，请转为 binary 或 ascii',
  )
  return fixedPages(file, start, count, recordSize(fields), decode)
}

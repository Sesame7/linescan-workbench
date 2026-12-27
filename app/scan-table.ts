import { check, mono, rejection, shape, type Raster } from './model.ts'
import { fields, num } from './table-cells.ts'

// One return per record. Explicit zero-based indices place samples, never the
// order of the text rows. An omitted sample and an invalid return are distinct.
export function scanTable(lines: string[], sep: string, header: string[]): Raster | undefined {
  let ambiguous = false
  const find = (...names: string[]) => {
    const first = header.findIndex(s => names.includes(s))
    if (first >= 0 && header.slice(first + 1).some(s => names.includes(s))) ambiguous = true
    return first
  }
  const line = find('scan_line', 'line', 'row'),
    column = find('column', 'col')
  const z = find('z', 'height'),
    light = find('gray', 'grey', 'intensity')
  if (line < 0 || column < 0 || (z < 0 && light < 0)) return
  if (header.includes('frame') && !header.includes('scan_line')) return
  const x = find('x'),
    y = find('y'),
    valid = find('valid'),
    zFlags = find('height_flags'),
    grayFlags = find('gray_flags')
  const clock = find('timestamp_us', 'time_ticks'),
    encoder = find('encoder'),
    counter = find('device_line', 'sensor_seq')
  check(
    !ambiguous &&
      (zFlags < 0 || z >= 0) &&
      (grayFlags < 0 || light >= 0) &&
      (valid < 0 || (z >= 0 ? zFlags : grayFlags) < 0),
    '扫描表有重复或歧义字段',
  )
  const timing = clock >= 0 || encoder >= 0 || counter >= 0
  check(y < 0 || (x >= 0 && z >= 0), '逐点 Y 坐标需要 X 和 Z')
  check(x < 0 || z >= 0, '实测 X 需要高度列')
  const count = lines.length
  check(count <= 4_000_000, '扫描表最多 400 万条记录')
  let w = 0,
    h = 0
  const place = new Uint32Array(count * 2)
  for (let i = 0; i < count; i++) {
    const cells = fields(lines[i], sep)
    check(cells.length === header.length, '第 ' + (i + 1) + ' 行列数不一致')
    const t = cells[line].trim(),
      c = cells[column].trim()
    const r = Number(t),
      k = Number(c)
    check(
      t !== '' &&
        c !== '' &&
        Number.isSafeInteger(r) &&
        r >= 0 &&
        r < 1e6 &&
        Number.isSafeInteger(k) &&
        k >= 0 &&
        k < 1e6,
      '扫描表行列号无效，记录 ' + (i + 1),
    )
    place[2 * i] = r
    place[2 * i + 1] = k
    w = Math.max(w, k + 1)
    h = Math.max(h, r + 1)
  }
  shape(w, h)
  const n = w * h,
    channels = [x, y, z, light].filter(k => k >= 0).length
  check(
    n * (8 + channels * 8) + place.byteLength + (timing ? h * 24 : 0) <= 128 * 1024 * 1024,
    '扫描表展开后过大，请核对行列号或分段打开',
  )
  const position = new Uint32Array(n)
  function status(flags: number, flag: number, max: number) {
    const absent = new Uint8Array(n).fill(1)
    const mask = flags >= 0 || flag >= 0 ? new Uint8Array(n) : undefined
    const set = (k: number, cells: string[]) => {
      const v = flags >= 0 ? num(cells[flags]) : 0
      check(Number.isInteger(v) && v >= 0 && v <= max, '扫描表无效原因码超出范围')
      absent[k] = v & rejection.absent
      if (mask) {
        const ok = flag >= 0 ? num(cells[flag]) : Number(!v)
        check(ok === 0 || ok === 1, '有效标志须为 0 或 1')
        mask[k] = ok
      }
    }
    return { set, channels: { mask, absent } }
  }
  const depth = z >= 0 ? status(zFlags, valid, 31) : undefined
  const intensity = light >= 0 ? status(grayFlags, z < 0 ? valid : -1, 3) : undefined
  const array = (k: number, size = n) => (k >= 0 ? new Float64Array(size).fill(NaN) : undefined)
  const axis = array(x),
    worldY = array(y),
    values = array(z),
    gray = array(light)
  const acquisition = timing
    ? { clock: array(clock, h), encoder: array(encoder, h), counter: array(counter, h) }
    : undefined
  function assign(a: Float64Array | undefined, at: number, row: string[], k: number) {
    if (!a || !row[k].trim()) return
    const next = num(row[k])
    if (Number.isNaN(next)) return
    check(Number.isSafeInteger(next), '扫描表时序字段须为安全整数')
    check(Number.isNaN(a[at]) || a[at] === next, '同一扫描行的时序值不一致，行 ' + at)
    a[at] = next
  }
  for (let i = 0; i < count; i++) {
    const r = place[2 * i],
      c = place[2 * i + 1],
      k = r * w + c
    if (position[k]) throw Error('扫描表位置重复，记录 ' + position[k] + ' / ' + (i + 1))
    position[k] = i + 1
    const cells = fields(lines[i], sep)
    depth?.set(k, cells)
    intensity?.set(k, cells)
    if (values) values[k] = num(cells[z])
    if (axis) axis[k] = num(cells[x])
    if (worldY) worldY[k] = num(cells[y])
    if (gray) gray[k] = num(cells[light])
    if (acquisition) {
      assign(acquisition.clock, r, cells, clock)
      assign(acquisition.encoder, r, cells, encoder)
      assign(acquisition.counter, r, cells, counter)
    }
  }
  const sensor = { acquisition, clockUs: timing && header[clock] !== 'time_ticks' }
  const image = gray
    ? { ...mono(gray, w, h, 'Scan · I', 'image'), ...sensor, ...intensity!.channels }
    : undefined
  if (!values) return image!
  return {
    ...mono(values, w, h, worldY ? 'Scan · XYZ' : axis ? 'Scan · XZ' : 'Scan · Z'),
    ...(!image && sensor),
    ...depth!.channels,
    axis,
    worldY,
    ...(worldY && { coordinates: 'map' as const }),
    embeddedImage: image,
  }
}

import { check, message, MAX_FILE } from './model.ts'

export const lineSchema = 'linescan-workbench/lines-1'
export const streamSuffix = /\.lsw\.jsonl$/i
export type Column = 'image' | 'height' | 'x'
export type Simulated = { role: 'control' | 'faults'; periodUs: number; pulses: number }
export const simulationLabel = ({ role }: Simulated) => (role === 'control' ? '模拟对照' : '模拟异常')
export interface LineHeader {
  simulated?: Simulated
  schema: typeof lineSchema
  columns: number
  first: number
  image?: 8 | 16
  height?: true
  x?: true
  timestamp_us?: true
  encoder?: true
}
type Values = (number | null)[]
export interface SensorRow {
  seq: number
  timestamp_us?: number | null
  encoder?: number | null
  image?: Values | null
  height?: Values | null
  x?: Values | null
}
const lineLimit = 2 * 1024 * 1024
export const streamSizeLimit = MAX_FILE
export function channels(h: LineHeader) {
  return (['image', 'height', 'x'] as const).filter(k => h[k])
}
const object = (q: unknown): q is Record<string, unknown> =>
  !!q && typeof q === 'object' && !Array.isArray(q)
function fields(q: Record<string, unknown>, keys: readonly string[]) {
  for (const key of Object.keys(q)) check(keys.includes(key), '未定义字段 ' + key.slice(0, 32))
}
const sequence = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
function parse(s: string) {
  check(s.length <= lineLimit, '单行记录超过 2 MiB')
  try {
    return JSON.parse(s) as unknown
  } catch {
    throw new Error('无法解析逐行 JSON')
  }
}
export function headerOf(line: string): LineHeader {
  check(line.length <= 4096, '记录头超过 4 KiB')
  const q = parse(line)
  check(object(q) && q.schema === lineSchema, '无法识别采集记录版本')
  fields(q, [
    'schema',
    'columns',
    'first',
    'image',
    'height',
    'x',
    'timestamp_us',
    'encoder',
    'simulated',
  ])
  if (q.simulated !== undefined) {
    const s = q.simulated
    check(
      q.timestamp_us &&
        q.encoder &&
        object(s) &&
        (s.role === 'control' || s.role === 'faults') &&
        sequence(s.periodUs) &&
        s.periodUs > 0 &&
        s.periodUs <= 1e9 &&
        sequence(s.pulses) &&
        s.pulses > 0 &&
        s.pulses <= 1e6,
      '模拟标记无效',
    )
    fields(s, ['role', 'periodUs', 'pulses'])
  }
  check(sequence(q.columns) && q.columns > 0 && q.columns <= 32768, '采集列数应为 1 至 32768')
  check(sequence(q.first), '采集起始序号无效')
  check(q.image === undefined || q.image === 8 || q.image === 16, '灰度位数应为 8 或 16')
  for (const k of ['height', 'x', 'timestamp_us', 'encoder'])
    check(q[k] === undefined || q[k] === true, k + ' 通道应标记为 true 或省略')
  check(q.image || q.height, '采集记录需要灰度或高度')
  check(!q.x || q.height, 'X 需要配套的高度通道')
  return q as unknown as LineHeader
}
function endOf(q: Record<string, unknown>) {
  check(sequence(q.end) && Object.keys(q).length === 1, '缺少有效的采集结束行')
  return q.end
}
export function footerOf(line: string) {
  const q = parse(line)
  check(object(q), '缺少采集结束行')
  return endOf(q)
}
export function lineLength(h: LineHeader, last: number) {
  const lines = last - h.first + 1
  check(lines > 0 && lines <= 250000, '采集跨度应为 1 至 250000 行')
  check(lines * h.columns * channels(h).length <= 16_000_000, '采集记录超过 1600 万通道采样，请分段记录')
  return lines
}
// All consumers share one framing and validation path. No acceptance of a
// partial UTF-8 code unit, an interrupted final line, or silent reordering.
export class RecordText {
  private decoder = new TextDecoder('utf-8', { fatal: true })
  private pending = ''
  get hasFooter() {
    return /^\s*\{\s*"end"\s*:\s*\d+\s*\}\s*$/.test(this.pending)
  }
  size = 0;
  *push(bytes: Uint8Array, final = false) {
    this.size += bytes.byteLength
    check(this.size <= streamSizeLimit, '采集记录超过 256 MiB，请分段记录')
    const text = this.pending + this.decoder.decode(bytes, { stream: !final })
    let start = 0
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', start)) {
      check(i - start <= lineLimit, '单行记录超过 2 MiB')
      if (i > start) {
        const line = text.slice(start, i).trim()
        if (line) yield line
      }
      start = i + 1
    }
    this.pending = text.slice(start)
    check(this.pending.length <= lineLimit, '单行记录超过 2 MiB')
    if (final && this.pending.trim()) {
      yield this.pending.trim()
      this.pending = ''
    }
  }
}
export class LineStream {
  header?: LineHeader
  last?: number
  end?: number
  records = 0
  received = 0
  imageCount = 0
  valid = 0
  dark = 0
  bright = 0
  timeSteps = 0
  elapsed = 0
  timeFaults = 0
  stalls = 0
  private previous?: Pick<SensorRow, 'seq' | 'timestamp_us' | 'encoder'>
  private columns: Column[] = []
  private keys: string[] = []
  get span() {
    return this.header ? (this.end ?? this.last ?? this.header.first - 1) - this.header.first + 1 : 0
  }
  get missing() {
    return this.span - this.received
  }
  get frequency() {
    return this.elapsed > 0 ? (1e6 * this.timeSteps) / this.elapsed : undefined
  }
  get validFraction() {
    return this.header?.height && this.span ? this.valid / (this.span * this.header.columns) : undefined
  }
  accept(line: string): SensorRow | undefined {
    this.records++
    try {
      if (!this.header) {
        this.header = headerOf(line)
        this.columns = channels(this.header)
        this.keys = ['seq', ...this.columns]
        if (this.header.timestamp_us) this.keys.push('timestamp_us')
        if (this.header.encoder) this.keys.push('encoder')
        return
      }
      const h = this.header
      check(this.end === undefined, '结束标记后仍有记录')
      const q = parse(line)
      check(object(q), '无效的行记录')
      if ('end' in q) {
        const end = endOf(q)
        check(this.last !== undefined && end >= this.last, '结束序号早于最后一条记录或没有数据')
        lineLength(h, end)
        this.end = end
        return
      }
      fields(q, this.keys)
      check(sequence(q.seq) && q.seq >= h.first, '行序号无效或早于起始序号')
      check(this.last === undefined || q.seq > this.last, '行号重复或倒序')
      lineLength(h, q.seq)
      if (h.timestamp_us)
        check(q.timestamp_us === null || sequence(q.timestamp_us), '时间戳应为非负整数微秒或 null')
      if (h.encoder)
        check(q.encoder === null || Number.isSafeInteger(q.encoder), '编码器应为累计整数或 null')
      const row = q as unknown as SensorRow
      const max = h.image === 16 ? 65535 : 255
      for (const k of this.columns) {
        const a = row[k]
        if (a === null) continue
        check(Array.isArray(a) && a.length === h.columns, k + ' 列数与记录头不一致')
        for (const v of a) {
          if (v === null) continue
          if (k === 'image') {
            check(Number.isInteger(v) && v >= 0 && v <= max, '灰度值超出位深')
            this.imageCount++
            if (v <= max * 0.01) this.dark++
            if (v >= max * 0.99) this.bright++
          } else check(Number.isFinite(v) && Math.abs(v) <= 1e100, k + ' 数值无效')
        }
      }
      if (row.height)
        for (let i = 0; i < row.height.length; i++)
          if (row.height[i] !== null && (!h.x || row.x?.[i] != null)) this.valid++
      const { seq, timestamp_us, encoder } = row
      const prev = this.previous
      if (prev && prev.seq + 1 === seq) {
        if (timestamp_us != null && prev.timestamp_us != null) {
          const dt = timestamp_us - prev.timestamp_us
          if (dt <= 0) this.timeFaults++
          else {
            this.timeSteps++
            this.elapsed += dt
          }
        }
        if (encoder != null && prev.encoder === encoder) this.stalls++
      }
      this.previous = { seq, timestamp_us, encoder }
      this.last = seq
      this.received++
      return row
    } catch (e) {
      throw new Error('采集记录 ' + this.records + ' · ' + message(e))
    }
  }
  finish() {
    check(this.header && this.end !== undefined, '采集未结束或记录不完整')
    return {
      header: this.header,
      end: this.end,
      received: this.received,
      missing: this.missing,
      frequency: this.frequency,
      validFraction: this.validFraction,
    }
  }
}
export async function* linesOf(file: Blob, stop?: AbortSignal) {
  const reader = new RecordText()
  const stride = 512 * 1024
  check(file.size <= streamSizeLimit, '采集记录超过 256 MiB，请分段记录')
  for (let i = 0; i < file.size; i += stride) {
    stop?.throwIfAborted()
    const chunk = new Uint8Array(await file.slice(i, i + stride).arrayBuffer())
    for (const record of reader.push(chunk, i + stride >= file.size)) yield record
  }
}

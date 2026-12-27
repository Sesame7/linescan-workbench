import { type Dataset, check, lineCount, recordAt, version } from './model.ts'
import type { Engine } from './data.ts'
import { median, pace, type Progress, type Pace } from './window.ts'
import { row, csvBlob } from './csv.ts'
import { travel, checkedSampling, resample, type Travel, type Sampling } from './motion.ts'
import { extract, type ExtractJob } from './extract.ts'
import { encoderCloud, type ScanResult } from './encoder-cloud.ts'

export interface TimingSpec {
  sampling?: Sampling
  /** Optional nominal increment, µs per line or raw ticks for embedded Profile data. */
  interval: number | null
  native?: true | 'us'
  /** optional nominal absolute count per line, pulses */
  pulses: number | null
  /** mm per pulse */
  scale: number | null
  tolerance: number
  direction: -1 | 0 | 1
  require: 'auto' | 'time' | 'encoder' | 'both'
}
export const defaultTiming = (): TimingSpec => ({
  interval: null,
  pulses: null,
  scale: null,
  tolerance: 15,
  direction: 0,
  require: 'auto',
})
export function checkTiming(q: TimingSpec, ds?: Dataset): TimingSpec {
  check(q && typeof q === 'object', '缺少时序参数')
  const { interval, pulses, scale, tolerance, direction, require } = q
  for (const v of [interval, pulses, scale])
    check(v === null || (Number.isFinite(v) && v > 0 && v < 1e12), '周期、脉冲与标定应为正数或留空')
  check(
    Number.isFinite(tolerance) && tolerance >= 0 && tolerance < 100,
    '偏差比例应在 0 至 100% 之间，不含 100%',
  )
  check(
    [-1, 0, 1].includes(direction) && ['auto', 'time', 'encoder', 'both'].includes(require),
    '时序条件无效',
  )
  check(q.native === undefined || q.native === true || q.native === 'us', '时序来源无效')
  if (q.sampling !== undefined) check(scale, '行程换算需要脉冲当量')
  return {
    interval,
    pulses,
    scale,
    tolerance,
    direction,
    require,
    ...(q.native ? { native: q.native } : {}),
    ...(q.sampling !== undefined && { sampling: checkedSampling(ds, q.sampling) }),
  }
}
export const embeddedTiming = (ds: Dataset): TimingSpec['native'] =>
  ds.embedded ? (ds.embedded.us ? 'us' : true) : undefined
export function embeddedSource(ds: Dataset) {
  if (ds.cut) return '原值包'
  if (ds.raw?.fields) return 'RAW 行记录'
  if (ds.recording) return '采集记录内置时序'
  return ds.format === 'Profile CSV' ? 'Profile 内置时序' : '扫描表'
}
export const periodUnit = (s: TimingSpec) => (s.native === true ? '刻度' : 'µs')
export interface TimingJob {
  source?: Pick<ExtractJob, 'settings' | 'scale'>
  file?: File
  spec: TimingSpec
  bytes: number
}
export interface Records {
  counter?: Float64Array
  index: Float64Array
  time?: Float64Array
  encoder?: Float64Array
  length: number
  skipped: number
}
interface Issue {
  start: number
  end: number
  why: string
  distance: number | null
  period: number | null
}
export interface Timing {
  measured?: ScanResult
  sampled?: { rows: number; repeated: number; missed: number; maxError: number; npz?: Blob }
  spec: TimingSpec
  records: number
  skipped: number
  lines: number
  bad: number
  missing: number
  clock: boolean
  encoder: boolean
  interval: number | null
  pulses: number | null
  sign: number
  speed: number | null
  pitch: number | null
  uniform: boolean
  travel?: Travel | string
  issues: Issue[]
  omitted: number
  csv?: Blob
  ranges: Array<[number, number] | null>
  axis: 'µs' | '脉冲' | '刻度'
  idle: boolean
}
const bytesMax = 64 * 1024 * 1024,
  limit = 1_000_000
const header = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[ (（[.]+/g, '_')
    .replace(/[\])）]/g, '')
    .replace(/[μµ]/g, 'u')
const isNumber = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
/** Numeric CSV or TSV only. Accept quoted header fields and quoted numbers. */
function split(line: string, delim: string) {
  return line.split(delim).map(s => {
    const v = s.trim()
    return v[0] === '"' && v.at(-1) === '"' ? v.slice(1, -1).trim() : v
  })
}
async function parseLog(ds: Dataset, text: string, tick: Pace): Promise<Records> {
  const re = /[^\r\n]+/g
  let m: RegExpExecArray | null
  const n = lineCount(ds)
  let count = 0
  for (let i = 0; i < text.length; i++)
    if (text[i] === '\n' || (text[i] === '\r' && text[i + 1] !== '\n')) count++
  const length = Math.min(limit, count + 1)
  const index = new Float64Array(length)
  let time: Float64Array | undefined, encoder: Float64Array | undefined
  let delim = '',
    names: string[] = [],
    seq = -1,
    frame = -1,
    rr = -1,
    t = -1,
    pos = -1,
    multiplier = 1
  let firstNS: bigint | undefined
  let rowNumber = 0,
    size = 0,
    skipped = 0
  while ((m = re.exec(text))) {
    const s = m[0].trim()
    if (!s || s.startsWith('#')) continue
    check(s.length <= 8192, '时序记录过长')
    rowNumber++
    if (!delim) {
      delim = s.includes('\t') ? '\t' : s.includes(';') ? ';' : ','
      names = split(s, delim).map(header)
      check(names.length <= 64, '时序文件列数过多')
      const at = (r: RegExp) => {
        const list = names.map((v, i) => (r.test(v) ? i : -1)).filter(i => i >= 0)
        check(list.length < 2, '时序文件包含重复字段')
        return list[0] ?? -1
      }
      seq = at(/^(?:line|scan_?line|line_?index|行号|扫描行)$/)
      frame = at(/^(?:frame|frame_?id|帧|帧号)$/)
      rr = at(/^(?:row|row_?id|帧内行)$/)
      if (seq < 0 && frame < 0) seq = rr
      check(seq >= 0 || (frame >= 0 && rr >= 0), '需要从 0 起算的 line，或 frame 与 row')
      t = at(/^(?:time|timestamp|ts|时间戳)_?(?:ns|us|ms|s)$/)
      pos = at(/^(?:encoder|encoder_?(?:count|ticks|pulses)|ticks|pulse_?count|pulses|编码器|累计脉冲)$/)
      check(t >= 0 || pos >= 0, '缺少时间戳单位或累计脉冲列')
      if (t >= 0) {
        time = new Float64Array(length)
        multiplier = names[t].endsWith('ns')
          ? 0.001
          : names[t].endsWith('us')
            ? 1
            : names[t].endsWith('ms')
              ? 1000
              : 1e6
      }
      if (pos >= 0) encoder = new Float64Array(length)
      continue
    }
    if ((rowNumber & 4095) === 0) await tick((0.4 * re.lastIndex) / text.length)
    check(rowNumber - 1 <= limit, '时序文件超过 100 万条记录')
    const values = split(s, delim)
    const error = '时序记录 ' + (rowNumber - 1) + ' 无效'
    check(values.length === names.length, error)
    const num = (j: number) => {
      const a = values[j],
        v = Number(a)
      check(isNumber.test(a) && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER, error)
      return v
    }
    const id =
      seq >= 0 ? num(seq) : ds.streamLines ? num(rr) : (num(frame) - ds.first) * ds.rows + num(rr)
    if (seq < 0 && ds.streamLines) check(num(frame) === 1, error)
    if (seq < 0)
      check(
        Number.isInteger(num(frame)) &&
          Number.isInteger(num(rr)) &&
          num(rr) >= 0 &&
          num(rr) < (ds.streamLines ?? ds.rows),
        error,
      )
    check(Number.isSafeInteger(id), error)
    if (id < 0 || id >= n) {
      check(seq < 0 && (ds.cropped || ds.solo != null), '时序行号超出当前扫描范围')
      skipped++
      continue
    }
    if (frame >= 0 && rr >= 0 && seq >= 0) {
      const v = recordAt(ds, id)
      check(v.frame === num(frame) && v.row === num(rr), '扫描行与帧位置不一致')
    }
    index[size] = id
    if (time) {
      if (values[t] === '') time[size] = NaN
      else if (multiplier === 0.001) {
        check(/^[+-]?\d{1,22}$/.test(values[t]), error)
        const ns = BigInt(values[t])
        firstNS ??= ns
        const delta = Number(ns - firstNS)
        check(Number.isSafeInteger(delta), '纳秒记录跨度超出精度范围')
        time[size] = delta / 1000
      } else time[size] = num(t) * multiplier
    }
    if (encoder) {
      const v = values[pos] === '' ? NaN : num(pos)
      check(Number.isNaN(v) || Number.isInteger(v), error)
      encoder[size] = v
    }
    size++
  }
  check(size > 1, '当前扫描范围内的时序记录不足')
  return { index, time, encoder, length: size, skipped }
}
const numberOrNull = (v: number) => (Number.isFinite(v) ? v : null)
const delta = (a: Float64Array | undefined, i: number) => (a && i ? a[i] - a[i - 1] : NaN)
function typical(data: Records) {
  const { length: n, index, time, encoder } = data
  const temp = new Float64Array(n)
  let votes = 0
  function pick(f: (i: number) => number, absolute = false) {
    let k = 0
    for (let i = 1; i < n; i++)
      if (index[i] === index[i - 1] + 1) {
        const v = f(i)
        if (Number.isFinite(v) && (absolute ? v !== 0 : v > 0)) {
          if (absolute) votes += Math.sign(v)
          temp[k++] = Math.abs(v)
        }
      }
    return numberOrNull(median(temp, k))
  }
  const dt = time ? pick(i => delta(time, i)) : null
  const dp = encoder ? pick(i => delta(encoder, i), true) : null
  const speed =
    time && encoder
      ? pick(i => {
          const us = delta(time, i)
          return us > 0 ? Math.abs(delta(encoder, i)) / us : NaN
        })
      : null
  return { dt, dp, sign: Math.sign(votes), speed }
}
export async function readTimingFile(
  ds: Dataset,
  file: NonNullable<TimingJob['file']> | NonNullable<Engine['timing']>,
  tick: Pace = pace(),
) {
  check(file.size <= bytesMax, '时序文件不能超过 64 MiB')
  const bytes = 'read' in file ? await file.read() : await file.arrayBuffer()
  return parseLog(ds, new TextDecoder('utf-8', { fatal: true }).decode(bytes), tick)
}
async function timingRecords(engine: Engine, job: TimingJob, tick: Pace): Promise<Records> {
  const ds = engine.active,
    n = lineCount(ds)
  const spec = job.spec
  const file = job.file ?? engine.timing
  let data: Records
  if (spec.native) {
    check(
      spec.native === embeddedTiming(ds) && n >= 2 && n <= limit && !job.file,
      '需要同单位的内置时序',
    )
    const meta = ds.embedded!
    const index = new Float64Array(n)
    const time = meta.clock ? new Float64Array(n) : undefined
    const encoder = meta.encoder ? new Float64Array(n) : undefined
    const counter = meta.counter ? new Float64Array(n) : undefined
    let length = 0
    // A frame can also be an internal page of one long recording. Keep original
    // scan lines through page boundaries and missing physical frames.
    for (let frame = ds.first; frame <= ds.last; frame++) {
      const start = (frame - ds.first) * ds.rows
      await tick((0.45 * start) / n)
      const r = await engine.layer(frame, ds.defaults.image ? 'image' : 'height')
      if (!r) continue
      const a = r.acquisition
      check(
        a &&
          (!time || a.clock) &&
          (!encoder || a.encoder) &&
          (!counter || a.counter) &&
          !!r.clockUs === !!meta.us,
        '缺少内置时序',
      )
      for (let i = 0; i < r.height; i++) {
        // A real line may still have a time or encoder if its counter is absent.
        if (
          !Number.isFinite(a.clock?.[i]) &&
          !Number.isFinite(a.encoder?.[i]) &&
          !Number.isFinite(a.counter?.[i]) &&
          ((meta.us && a.counter) || r.absent?.subarray(i * r.width, (i + 1) * r.width).every(Boolean))
        )
          continue
        index[length] = start + i
        if (time) time[length] = a.clock![i]
        if (encoder) encoder[length] = a.encoder![i]
        if (counter) counter[length] = a.counter![i]
        length++
      }
    }
    check(length > 1, '当前扫描范围内的时序记录不足')
    const trim = (v?: Float64Array) => v?.subarray(0, length)
    data = {
      index: index.subarray(0, length),
      time: trim(time),
      encoder: trim(encoder),
      counter: trim(counter),
      length,
      skipped: 0,
    }
  } else {
    check(file, '缺少与数据组同名的 .timing.csv 或 .timing.tsv')
    data = await readTimingFile(ds, file, tick)
  }
  return data
}
export async function inspectTiming(
  engine: Engine,
  job: TimingJob,
  progress?: Progress,
): Promise<Timing> {
  const ds = engine.active,
    n = lineCount(ds)
  const spec = checkTiming(job.spec, ds),
    { interval, pulses, scale, tolerance, require } = spec
  const write = !!(spec.sampling && job.bytes)
  const tick = pace(write || spec.sampling?.kind === 'ply' ? (v, t) => progress?.(v * 0.2, t) : progress)
  const ticks = spec.native === true
  const data = await timingRecords(engine, job, tick)
  const { index, time, encoder, length: N, skipped } = data
  const idle = !!(
    spec.native &&
    time &&
    encoder &&
    !pulses &&
    !scale &&
    !spec.direction &&
    encoder.every(v => v === 0)
  )
  check(time || (!interval && require !== 'time' && require !== 'both'), '时序文件缺少时间戳')
  check(
    encoder || (!pulses && !scale && !spec.direction && require !== 'encoder' && require !== 'both'),
    '时序文件缺少编码器记录',
  )
  const { dt, dp, sign, speed } = typical(data)
  const path = encoder && scale ? travel(data, spec, n) : undefined
  const target = interval ?? dt,
    step = pulses ?? dp,
    direction = spec.direction || sign
  const pitch = scale && dp ? dp * scale : null
  const issues: Issue[] = []
  const ranges: Timing['ranges'] = new Array(Math.min(120, n)).fill(null)
  let omitted = 0,
    bad = 0,
    regular = true
  const save = N * 150 <= job.bytes
  const parts: BlobPart[] = []
  let buffer = save
    ? row([
        'line',
        'frame',
        'row',
        ...(ticks
          ? ['sensor_frame', 'time_ticks', 'from_start_ticks', 'delta_ticks']
          : spec.native
            ? ['sensor_seq', 'timestamp_us', 'from_start_us', 'delta_us']
            : ['from_start_us', 'delta_us']),
        'encoder',
        'delta_pulses',
        'pitch_mm',
        'travel_mm',
        'speed_mm_s',
        'issue',
        ticks ? 'target_ticks' : 'target_us',
        'target_pulses',
        'mm_per_pulse',
        'tolerance_pct',
        'direction',
        'workbench_version',
      ])
    : ''
  const deviation = (x: number, t: number | null) =>
    !t || Math.abs(x - t) > t * (tolerance / 100 + 1e-10)
  let last: Issue | undefined
  function mark(start: number, end: number, why: string, period = NaN, dist = NaN) {
    if (last && last.why === why && last.end === start - 1) {
      last.end = end
      return
    }
    last = { start, end, why, distance: numberOrNull(dist), period: numberOrNull(period) }
    if (issues.length < 500) issues.push(last)
    else omitted++
  }
  const sorted = index.slice(0, N).sort()
  const origin = time?.subarray(0, N).find(Number.isFinite)
  let missing = 0,
    previous = -1
  for (let i = 0; i <= N; i++) {
    const line = i === N ? n : sorted[i]
    if (line > previous + 1) {
      mark(previous + 1, line - 1, '缺少记录')
      missing += line - previous - 1
    }
    previous = line
  }
  for (let i = 0; i < N; i++) {
    if ((i & 4095) === 0) await tick(0.45 + (0.54 * i) / N)
    const line = index[i],
      prev = i ? index[i - 1] : -1,
      advance = line - prev
    const us = delta(time, i),
      count = delta(encoder, i),
      k = Math.floor((line * ranges.length) / n)
    const flags: string[] = []
    if (data.counter) {
      if (!Number.isSafeInteger(data.counter[i])) flags.push('采集帧号无效')
      else if (i && data.counter[i] - data.counter[i - 1] !== (ticks ? 1 : advance))
        flags.push(ticks ? '采集帧号不连续' : '设备行号不连续')
    }
    if (advance <= 0) {
      flags.push(advance ? '行号倒退' : '重复行号')
    }
    if (time) {
      if (!Number.isFinite(time[i])) flags.push('时间缺失')
      else if (i && Number.isFinite(us)) {
        if (us <= 0) flags.push('时间未递增')
        else if (advance === 1 && deviation(us, target)) flags.push('周期偏差')
      }
    }
    if (encoder && !idle) {
      if (i && Math.abs(count) !== dp) regular = false
      if (!Number.isFinite(encoder[i])) flags.push('脉冲缺失')
      else if (i && Number.isFinite(count)) {
        if (!count) flags.push('脉冲停滞')
        else if (Math.sign(count) !== direction) flags.push('脉冲反向')
        else if (advance === 1 && deviation(Math.abs(count), step)) flags.push('脉冲偏差')
      }
    }
    const reason = flags.join(' · ')
    if (reason) {
      bad++
      mark(line, line, reason, us, count)
    }
    const value = time ? us : Math.abs(count)
    if (i && advance === 1 && Number.isFinite(value)) {
      const old = ranges[k]
      ranges[k] = old ? [Math.min(old[0], value), Math.max(old[1], value)] : [value, value]
    }
    if (save) {
      const p = recordAt(ds, line)
      buffer += row([
        line,
        p.frame,
        p.row,
        ...(spec.native ? [data.counter?.[i], time?.[i]] : []),
        time && origin !== undefined ? time[i] - origin : null,
        us,
        encoder?.[i],
        count,
        advance === 1 && scale ? Math.abs(count) * scale : null,
        path && typeof path !== 'string' ? (encoder![i] - encoder![0]) * path.sign * scale! : null,
        !ticks && advance === 1 && scale && us > 0 ? (1e6 * Math.abs(count) * scale) / us : null,
        reason || (advance > 1 ? '前方缺记录' : idle ? '编码器恒为 0' : ''),
        target,
        step,
        scale,
        tolerance,
        direction,
        version,
      ])
      if (buffer.length > 256 * 1024) {
        parts.push(buffer)
        buffer = ''
      }
    }
  }
  issues.sort((a, b) => a.start - b.start)
  await tick(1, true)
  let sampled: Timing['sampled']
  let measured: Timing['measured']
  if (spec.sampling && path && typeof path !== 'string') {
    const box = spec.sampling.box ?? { left: 0, right: ds.cols, top: 0, bottom: n }
    const source = job.source ?? { settings: ds.defaults, scale: {} }
    const advance: Progress = (v, t) => progress?.(t * 0.2 + v * 0.8, t)
    if (spec.sampling.kind === 'ply') {
      measured = await encoderCloud(
        engine,
        { ...source, box },
        path,
        spec.scale!,
        data.encoder!,
        write,
        advance,
      )
    } else {
      const m = resample(data, spec, path, n, box)
      sampled = {
        rows: m.line.length,
        repeated: m.repeated,
        missed: m.missed,
        maxError: m.maxError,
        npz: write ? await extract(engine, { ...source, box }, advance, m) : undefined,
      }
    }
  }
  return {
    ...(sampled && { sampled }),
    ...(measured && { measured }),
    spec: { ...spec, require: time && encoder ? 'both' : time ? 'time' : 'encoder' },
    records: N,
    skipped,
    lines: n,
    bad,
    missing,
    clock: !!time,
    encoder: !!encoder,
    interval: dt,
    pulses: dp,
    sign,
    speed: !ticks && scale && speed !== null ? speed * scale * 1e6 : null,
    pitch,
    ...(path && { travel: path }),
    uniform: !!(pitch && pitch < 1e9 && N >= 8 && !bad && !missing && direction && regular),
    issues,
    omitted,
    ranges,
    axis: time ? periodUnit(spec) : '脉冲',
    idle,
    csv: save ? csvBlob([...parts, buffer]) : undefined,
  }
}

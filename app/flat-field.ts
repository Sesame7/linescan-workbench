import { check, lineCount, version, type Bounds, type Dataset } from './model.ts'
import type { Engine } from './data.ts'
import { checkedBox, pace, median, readWindow, type Pace, type Progress } from './window.ts'
import { layout, compatible } from './source-layout.ts'
import { csvBlob, row } from './csv.ts'

const schema = 'linescan-workbench/flat-1'
export const flatLimit = 8_000_000
export const flatColumns = 65536
export interface Exposure {
  id: number
  start: number
  end?: number
}
export interface FlatSpec {
  light: Exposure
  dark?: Exposure
  saturation: number | null
  minimum: number
}
interface Band {
  start: number
  rows: number
  median: (number | null)[]
  valid: number[]
  clipped: number[]
}
export interface FlatFile {
  schema: typeof schema
  version: string
  input: ReturnType<typeof layout>
  origin: number
  saturation: number | null
  minimum: number
  sensorMax: number | null
  light: Band
  dark?: Band
}
export interface FlatProfile {
  file: FlatFile
  target: number
  gain: Float64Array
  bias: Float64Array
  bad: number
  flags: Uint8Array
  maxGain: number
  minGain: number
}
export interface FlatJob {
  spec?: FlatSpec
  file?: FlatFile
  box: Bounds
}
export interface FlatPreview {
  box: Bounds
  profile: FlatProfile
  data: Float64Array
  valid: number
  saturated: number
  before: number
  after: number
}
export const flatReasons = ['可用', '参考缺测', '参考饱和', '响应非正', '响应偏低']
export const supportsFlat = (ds: Dataset) =>
  !!ds.defaults.image &&
  ds.linearGray &&
  !ds.cut?.flat &&
  !ds.cut?.laser &&
  ds.cols <= flatColumns &&
  ds.kind !== 'profile' &&
  ds.kind !== 'points'
const maximum = (n: number | null) => check(n === null || (Number.isFinite(n) && n > 0), '饱和值无效')
function checkedBand(b: Band, n: number, limit: number | null) {
  check(
    b &&
      Number.isSafeInteger(b.start) &&
      b.start >= 0 &&
      Number.isSafeInteger(b.rows) &&
      b.rows >= 8 &&
      b.rows * n <= flatLimit &&
      [b.median, b.valid, b.clipped].every(t => Array.isArray(t) && t.length === n),
    '参考场尺寸无效',
  )
  for (let i = 0; i < n; i++) {
    const v = b.median[i],
      count = b.valid[i],
      clipped = b.clipped[i]
    check(
      Number.isSafeInteger(count) &&
        count >= 0 &&
        Number.isSafeInteger(clipped) &&
        clipped >= 0 &&
        count + clipped <= b.rows &&
        (count === 0 ? v === null : v !== null && Number.isFinite(v) && (limit === null || v < limit)),
      '参考场统计值无效',
    )
  }
}

// Recompute gains from measured column medians on every load. Never trust
// arbitrary factors or status flags in a portable document.
export function flatProfile(ds: Dataset, file: FlatFile): FlatProfile {
  check(supportsFlat(ds) && file?.schema === schema, '需要未校正的单通道灰度数据和平场系数')
  compatible(file.input, ds, '平场系数')
  check(file.sensorMax === (ds.imageWhite ?? null), '灰度满量程不一致')
  check(file.origin === (ds.cut?.box.left ?? 0), '平场列起点不一致')
  const { minimum, light, dark, saturation } = file
  check(Number.isFinite(minimum) && minimum >= 1 && minimum <= 100, '最低响应应在 1 到 100% 之间')
  maximum(saturation)
  const n = ds.cols
  checkedBand(light, n, saturation)
  if (dark !== undefined) checkedBand(dark, n, saturation)
  const flags = new Uint8Array(n),
    gain = new Float64Array(n).fill(NaN),
    bias = new Float64Array(n).fill(NaN)
  const pool = new Float64Array(n)
  let used = 0
  for (let i = 0; i < n; i++) {
    for (const b of dark ? [dark, light] : [light]) {
      if (b.valid[i] * 5 < b.rows * 4) flags[i] = b.clipped[i] * 5 > b.rows ? 2 : 1
    }
    if (flags[i]) continue
    bias[i] = dark ? dark.median[i]! : 0
    const signal = light.median[i]! - bias[i]
    if (!Number.isFinite(signal) || signal <= 0) flags[i] = 3
    else pool[used++] = signal
  }
  check(used > 0, '没有可用参考列，请核对明暗场与饱和值')
  const target = median(pool, used)
  let minGain = Infinity,
    maxGain = 0,
    bad = 0
  for (let i = 0; i < n; i++) {
    if (!flags[i]) {
      const signal = light.median[i]! - bias[i]
      if (signal < target * (minimum / 100)) flags[i] = 4
      else {
        const g = target / signal
        check(Number.isFinite(g) && g > 0, '校正系数超出范围')
        gain[i] = g
        minGain = Math.min(minGain, g)
        maxGain = Math.max(maxGain, g)
      }
    }
    if (flags[i]) bad++
  }
  return { file, gain, bias, flags, target, bad, minGain, maxGain }
}

async function reference(e: Engine, q: Exposure) {
  check(q && Number.isSafeInteger(q.id) && q.id >= 0 && e.groups[q.id], '请选择参考数据')
  const ds = e.active
  const ref =
    ds.id === q.id
      ? e
      : await e.select({
          id: q.id,
          raw: ds.raw,
          mode: ds.textMode,
          interpret: ds.canReinterpret ? 'image' : undefined,
        })
  const a = ref.active
  check(
    supportsFlat(a) &&
      a.imageWhite === ds.imageWhite &&
      a.cols === ds.cols &&
      a.defaults.image!.type === ds.defaults.image!.type &&
      (a.cut?.box.left ?? 0) === (ds.cut?.box.left ?? 0),
    '参考场与当前灰度的列数、类型或起点不符',
  )
  const start = q.start,
    end = q.end ?? Math.min(lineCount(a), start + Math.min(256, Math.floor(flatLimit / ds.cols)))
  const box = checkedBox(a, { left: 0, right: a.cols, top: start, bottom: end }, flatLimit)
  check(end - start >= 8, '参考场至少需要 8 行')
  return { ref, box }
}

async function imageRange(e: Engine, box: Bounds, tick: Pace, from: number, to: number) {
  return readWindow(e, box, 'image', e.active.defaults, { limit: flatLimit, tick, from, to, mono: true })
}

async function band(
  e: Engine,
  box: Bounds,
  limit: number | null,
  tick: Pace,
  from: number,
  to: number,
): Promise<Band> {
  const a = await imageRange(e, box, tick, from, (from + to) / 2)
  const result: Band = { start: box.top, rows: a.height, median: [], valid: [], clipped: [] }
  const buf = new Float64Array(a.height)
  for (let col = 0; col < a.width; col++) {
    let n = 0,
      clip = 0
    for (let i = col; i < a.data.length; i += a.width) {
      const v = a.data[i]
      if (!Number.isFinite(v)) continue
      if (limit !== null && v >= limit) clip++
      else buf[n++] = v
    }
    result.valid.push(n)
    result.clipped.push(clip)
    result.median.push(n ? median(buf, n) : null)
    if (col % 64 === 0 || a.height > 65536)
      await tick(from + (to - from) * (0.5 + (0.5 * col) / a.width))
  }
  return result
}

export const flatValue = (v: number, i: number, p: FlatProfile) => {
  if (!Number.isFinite(v) || (p.file.saturation !== null && v >= p.file.saturation)) return NaN
  const z = (v - p.bias[i]) * p.gain[i]
  return Number.isFinite(z) ? z : NaN
}

export async function inspectFlat(e: Engine, q: FlatJob, progress?: Progress): Promise<FlatPreview> {
  const ds = e.active
  check(supportsFlat(ds), '需要未校正的单通道灰度图')
  const tick = pace(progress),
    box = checkedBox(ds, q.box, flatLimit)
  let file = q.file
  if (!file) {
    const spec = q.spec
    check(spec, '缺少参考场')
    maximum(spec.saturation)
    const light = await reference(e, spec.light)
    const dark = spec.dark ? await reference(e, spec.dark) : undefined
    if (dark?.ref.active.id === light.ref.active.id)
      check(dark.box.top >= light.box.bottom || light.box.top >= dark.box.bottom, '明暗场不能重叠')
    const limit = spec.saturation ?? ds.imageWhite ?? null
    file = {
      schema,
      version,
      input: layout(ds),
      origin: ds.cut?.box.left ?? 0,
      sensorMax: ds.imageWhite ?? null,
      minimum: spec.minimum,
      saturation: limit,
      light: await band(light.ref, light.box, limit, tick, 0.01, dark ? 0.29 : 0.57),
      dark: dark ? await band(dark.ref, dark.box, limit, tick, 0.29, 0.57) : undefined,
    }
  }
  const profile = flatProfile(ds, file)
  const a = await imageRange(e, box, tick, 0.57, 0.79)
  let valid = 0,
    saturated = 0
  const buf = new Float64Array(a.height),
    raw: number[] = [],
    fixed: number[] = []
  for (let x = 0; x < a.width; x++) {
    let n = 0
    const col = x + box.left
    for (let i = x; i < a.data.length; i += a.width) {
      const v = a.data[i]
      if (Number.isFinite(v) && file.saturation !== null && v >= file.saturation) saturated++
      const z = flatValue(v, col, profile)
      if (Number.isFinite(z)) buf[n++] = v
      a.data[i] = z
    }
    if (n) {
      const v = median(buf, n)
      raw.push(v)
      fixed.push(flatValue(v, col, profile))
      valid += n
    }
    if (x % 64 === 0 || a.height > 65536) await tick(0.79 + (0.2 * x) / a.width)
  }
  function spread(v: number[]) {
    if (!v.length) return NaN
    let mean = 0,
      m2 = 0,
      n = 0
    for (const z of v) {
      const diff = z - mean
      mean += diff / ++n
      m2 += diff * (z - mean)
    }
    check(Number.isFinite(m2), '列间差异超出数值范围')
    return Math.sqrt(Math.max(0, m2 / n))
  }
  await tick(1, true)
  return { box, profile, data: a.data, valid, saturated, before: spread(raw), after: spread(fixed) }
}

export function flatCSV(p: FlatProfile) {
  const { light, dark, saturation, origin, minimum } = p.file
  const rows = [
    row([
      'column',
      'status',
      'dark',
      'light',
      'signal',
      'gain',
      'target',
      'saturation',
      'min_percent',
      'dark_valid',
      'dark_clipped',
      'dark_start',
      'dark_rows',
      'light_valid',
      'light_clipped',
      'light_start',
      'light_rows',
      'workbench_version',
    ]),
  ]
  for (let i = 0; i < p.flags.length; i++) {
    const v = light.median[i]
    rows.push(
      row([
        origin + i,
        flatReasons[p.flags[i]],
        dark?.median[i] ?? (dark ? null : 0),
        v,
        v === null ? null : v - p.bias[i],
        p.gain[i],
        p.target,
        saturation,
        minimum,
        dark?.valid[i],
        dark?.clipped[i],
        dark?.start,
        dark?.rows,
        light.valid[i],
        light.clipped[i],
        light.start,
        light.rows,
        version,
      ]),
    )
  }
  return csvBlob(rows)
}
export function readFlat(text: string, ds: Dataset) {
  check(text.length < 16 * 1024 * 1024, '平场文件过大')
  let parsed
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法解析平场文件')
  }
  const p = flatProfile(ds, parsed)
  // Save only the calibrated fields, omitting source paths and unrelated metadata.
  const bandCopy = ({ start, rows, median, valid, clipped }: Band) => ({
    start,
    rows,
    median,
    valid,
    clipped,
  })
  const { origin, saturation, sensorMax, minimum, dark, light } = p.file
  return {
    schema,
    version,
    input: layout(ds),
    origin,
    saturation,
    sensorMax,
    minimum,
    dark: dark ? bandCopy(dark) : undefined,
    light: bandCopy(light),
  } satisfies FlatFile
}

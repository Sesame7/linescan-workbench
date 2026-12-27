import { check, type Bounds, type Dataset } from './model.ts'
import { checkedBox } from './window.ts'
import type { Records, TimingSpec } from './timing.ts'
import { checkedScale, type Scale } from './scale.ts'

export interface Travel {
  min: number
  max: number
  span: number
  sign: 1 | -1
}
interface Uniform {
  kind?: undefined
  box?: Bounds
  pitch: number
  tolerance: number
}
export type Sampling = Uniform | { kind: 'ply'; box?: Bounds }
export function scanScale(ds: Dataset, scale: Scale) {
  const s = checkedScale(scale, ds)
  const x = ds.paired || ds.axis ? s.x : s.column
  check(x && s.z, '实测点云需要横向与高度标定')
  return { x, z: s.z }
}
function checkStep(pitch: number, tolerance: number) {
  check(Number.isFinite(pitch) && pitch >= 1e-9 && pitch < 1e9, '等距行距应为正数')
  check(
    Number.isFinite(tolerance) && tolerance >= 0 && tolerance <= 2 * pitch,
    '取样偏差应在 0 至两倍行距之间',
  )
}
export function checkedSampling(ds: Dataset | undefined, q: Sampling): Sampling {
  check(ds && !ds.cut && q, '请在原始扫描上按编码器取样')
  check(!ds.coordinates, 'XYZ 坐标图已包含逐点 Y 坐标')
  const box = q.box === undefined ? undefined : checkedBox(ds, q.box)
  if (box) check(box.bottom - box.top >= 2, '取样范围至少需要两行')
  if (q.kind === 'ply') {
    check(ds.defaults.height, '实测点云需要高度通道')
    check(!('pitch' in q || 'tolerance' in q), '实测点云不能使用等距取样参数')
    return { kind: 'ply', ...(box && { box }) }
  }
  check(q.kind === undefined, '未知行程输出')
  const { pitch, tolerance } = q
  checkStep(pitch, tolerance)
  return { pitch, tolerance, ...(box && { box }) }
}
export interface MotionParameters {
  pitch: number
  tolerance: number
  unit: number
  sign: 1 | -1
  origin: number
  lines: number
}
export interface Motion extends MotionParameters {
  line: Float64Array
  pulse: Float64Array
  maxError: number
  repeated: number
  missed: number
}
export const motionLimit = 1_000_000

/** Retiming needs a single strictly monotone trajectory in acquisition order.
 * Nominal timing/step deviations are allowed, ambiguous row identities are not. */
export function travel(r: Records, spec: TimingSpec, lines: number): Travel | string {
  const { counter, index, time, encoder: p } = r
  if (!p || !spec.scale) return '缺少编码器记录或脉冲当量'
  if (r.length !== lines || lines < 8 || lines > motionLimit) return '需至少 8 行且每行有一条记录'
  const sign = p[1] > p[0] ? 1 : -1
  if (spec.direction && spec.direction !== sign) return '运动方向与设定不符'
  let min = Infinity,
    max = 0
  for (let i = 0; i < lines; i++) {
    if (
      index[i] !== i ||
      (counter && (!Number.isSafeInteger(counter[i]) || (i && counter[i] !== counter[i - 1] + 1)))
    )
      return '行号有缺口或不连续'
    if (time && (!Number.isFinite(time[i]) || (i && time[i] <= time[i - 1]))) return '时钟缺失或未递增'
    if (!Number.isSafeInteger(p[i]) || !Number.isSafeInteger(p[i] - p[0]))
      return '编码器计数缺失或超出精度'
    if (!i) continue
    const delta = (p[i] - p[i - 1]) * sign
    if (delta <= 0) return '编码器停滞或反向'
    min = Math.min(min, delta)
    max = Math.max(max, delta)
  }
  const unit = spec.scale,
    span = (p[lines - 1] - p[0]) * sign * unit
  if (!(min * unit >= 1e-9 && span < 1e12)) return '累计位移超出数值范围'
  return { sign, min: min * unit, max: max * unit, span }
}
export function motionSettings(value: MotionParameters) {
  const issue = '等距取样参数无效'
  check(value, issue)
  const { pitch, tolerance, unit, sign, origin, lines } = value
  checkStep(pitch, tolerance)
  check(
    Number.isFinite(unit) &&
      unit > 0 &&
      unit < 1e12 &&
      (sign === 1 || sign === -1) &&
      Number.isSafeInteger(origin) &&
      Number.isSafeInteger(lines) &&
      lines >= 8 &&
      lines <= motionLimit,
    issue,
  )
  return { pitch, tolerance, unit, sign, origin, lines }
}
export function displacement(m: Pick<MotionParameters, 'sign' | 'unit' | 'origin'>, pulse: number) {
  return pulse === m.origin ? 0 : m.sign * (pulse - m.origin) * m.unit
}
const rounding = (size: number) => size * Number.EPSILON * 8
export function samplingError(m: MotionParameters, pulse: number, outputLine: number) {
  const at = displacement(m, pulse)
  const err = at - outputLine * m.pitch
  const eps = rounding(Math.max(at, m.pitch))
  return Math.abs(err) <= eps
    ? 0
    : Math.abs(Math.abs(err) - m.tolerance) <= eps
      ? Math.sign(err) * m.tolerance
      : err
}
export function motionMap(
  config: MotionParameters,
  line: Float64Array,
  pulse: Float64Array,
  top: number,
): Motion {
  const m = motionSettings(config)
  const issue = '等距取样来源与编码器记录不符'
  let maxError = 0,
    repeated = 0,
    missed = 0,
    previous = -1
  check(line.length === pulse.length && top >= 0 && top + line.length <= motionLimit, issue)
  for (let i = 0; i < line.length; i++) {
    const v = line[i],
      p = pulse[i]
    if (Number.isNaN(v) && Number.isNaN(p)) {
      missed++
      continue
    }
    const at = displacement(m, p)
    const error = Math.abs(samplingError(m, p, i + top))
    check(
      Number.isSafeInteger(v) &&
        v >= 0 &&
        v < m.lines &&
        Number.isSafeInteger(p) &&
        Number.isSafeInteger(p - m.origin) &&
        at >= 0 &&
        at < 1e12 &&
        error <= m.tolerance,
      issue,
    )
    if (previous >= 0) {
      if (v === line[previous]) {
        check(p === pulse[previous], issue)
        repeated++
      } else check(v > line[previous] && (p - pulse[previous]) * m.sign > 0, issue)
    }
    maxError = Math.max(maxError, error)
    previous = i
  }
  return { ...m, line, pulse, maxError, repeated, missed }
}
export function cropMotion(m: Motion, b: Bounds, top: number) {
  return motionMap(m, m.line.slice(b.top, b.bottom), m.pulse.slice(b.top, b.bottom), top)
}

/** Nearest measured row, ties go to the earlier line. Use a single pass and
 * leave unsupported output locations empty. Never interpolate across a gap. */
export function resample(r: Records, spec: TimingSpec, track: Travel, lines: number, box: Bounds) {
  const q = spec.sampling!
  check(!q.kind, '等距取样参数无效')
  const { pitch, tolerance } = q
  const { top, bottom } = box
  const p = r.encoder!
  const m = motionSettings({
    pitch,
    tolerance,
    unit: spec.scale!,
    sign: track.sign,
    origin: p[top],
    lines,
  })
  const last = displacement(m, p[bottom - 1]) / pitch
  const count = 1 + Math.floor(last + rounding(Math.max(1, last)))
  check(count >= 2 && count <= motionLimit, '等距结果需为 2 到 100 万行，请调整行距或选区')
  const line = new Float64Array(count).fill(NaN),
    pulse = new Float64Array(count).fill(NaN)
  let idx = top
  for (let i = 0; i < count; i++) {
    const target = i * pitch
    const eps = rounding(Math.max(target, pitch))
    while (
      idx + 1 < bottom &&
      target - displacement(m, p[idx]) > displacement(m, p[idx + 1]) - target + eps
    )
      idx++
    if (Math.abs(samplingError(m, p[idx], i)) <= tolerance) {
      line[i] = idx
      pulse[i] = p[idx]
    }
  }
  const axis = motionMap(m, line, pulse, 0)
  check(count - axis.missed - axis.repeated >= 2, '可匹配的原始行不足，请调整行距或允许偏差')
  return axis
}

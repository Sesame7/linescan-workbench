import { check, type Bounds, type Dataset } from './model.ts'
import { checkedScale, checkedSettings, type Scale, type Settings } from './scale.ts'
import { layout, compatible, object } from './source-layout.ts'
import { checkedBox } from './window.ts'
import { makePlan } from './plan.ts'
import { standard } from './inspection.ts'
import { defaultTiming } from './timing.ts'
import { suiteOf } from './suite.ts'

export function simulationChecks(target: Dataset) {
  const { periodUs, pulses } = target.recording!.simulated!
  const spec = {
    ...defaultTiming(),
    interval: periodUs,
    pulses,
    native: 'us' as const,
    require: 'both' as const,
    direction: 1 as const,
  }
  return suiteOf('模拟复核', [
    { name: '周期与脉冲', plan: makePlan(target, target.defaults, {}, { kind: 'timing', spec }) },
    {
      name: '采集检查',
      plan: makePlan(target, target.defaults, {}, { kind: 'inspection', criteria: standard }),
    },
  ])
}

export const scenarioSchema = 'linescan-workbench/simulation-1'
export const eventNames = {
  drop: '缺行',
  hold: '重复行',
  pulse: '编码器停滞',
  speed: '先快后慢',
  delay: '触发延迟',
  gain: '曝光增益',
  blur: '横向失焦',
  echo: '激光丢点',
  noise: '高度噪声',
  relief: '局部高差',
}
export type Fault = keyof typeof eventNames
export interface Disturbance {
  kind: Fault
  // Output coordinates are zero-based, end and right are exclusive.
  start: number
  end: number
  left?: number
  right?: number
  amount?: number
}
export interface Scenario {
  schema: typeof scenarioSchema
  input: ReturnType<typeof layout>
  box: Bounds
  settings: Settings
  scale: Scale
  seed: number
  periodUs: number
  pulses: number
  events: Disturbance[]
}
export function canSimulate(ds: Dataset) {
  return ds.kind !== 'points' && ds.kind !== 'profile' && !ds.pathScale && !ds.coordinates
}
export function applicable(ds: Dataset, kind: Fault) {
  switch (kind) {
    case 'gain':
    case 'blur':
      return !!ds.defaults.image
    case 'echo':
    case 'noise':
    case 'relief':
      return !!ds.defaults.height
    default:
      return true
  }
}
export const pixelEvent = (k: Fault) => ['gain', 'blur', 'echo', 'noise', 'relief'].includes(k)
export const strengths: Partial<Record<Fault, string>> = {
  speed: '步距变化 · 脉冲',
  delay: '额外延迟 · µs',
  gain: '曝光倍数',
  blur: '模糊半径 · px',
  noise: '噪声幅值 · 原始单位',
  relief: '高度变化 · 原始单位',
}
const integer = (n: number, low: number, high: number) =>
  Number.isSafeInteger(n) && n >= low && n <= high
export function simulationChannels(ds: Dataset) {
  return Number(!!ds.defaults.image) + Number(!!ds.defaults.height) + Number(!!(ds.paired || ds.axis))
}
export const simulationLimit = 4_000_000
export function validateScenario(ds: Dataset, q: Scenario): Scenario {
  const issue = '模拟参数无效'
  check(canSimulate(ds), '仅支持按行采集的灰度或高度数据')
  check(object(q) && q.schema === scenarioSchema, issue)
  compatible(q.input, ds)
  const box = checkedBox(ds, q.box)
  const w = box.right - box.left,
    h = box.bottom - box.top
  check(
    w <= 32768 && h >= 2 && h <= 250000 && w * h * simulationChannels(ds) <= simulationLimit,
    '模拟范围需至少两行，最多 400 万通道采样，请调整视区或选区',
  )
  const settings = checkedSettings(q.settings, ds),
    scale = checkedScale(q.scale, ds)
  const { periodUs, pulses, seed } = q
  check(
    integer(seed, 0, 0xffffffff) && integer(periodUs, 1, 1000000000) && integer(pulses, 1, 1000000),
    issue,
  )
  check(Array.isArray(q.events) && q.events.length >= 1 && q.events.length <= 64, issue)
  let last = 0
  const events = q.events.map((e): Disturbance => {
    check(object(e) && typeof e.kind === 'string' && Object.hasOwn(eventNames, e.kind), issue)
    const { kind, start, end, left, right, amount } = e
    check(applicable(ds, kind), '模拟异常与通道不符')
    check(
      integer(start, 0, h - 1) && integer(end, start + 1, h) && start >= last,
      '模拟区间需按行排序，不能相互重叠',
    )
    last = end
    const result: Disturbance = { kind, start, end }
    if (pixelEvent(kind)) {
      check(integer(left!, 0, w - 1) && integer(right!, left! + 1, w), '模拟列范围无效')
      result.left = left
      result.right = right
    } else check(left === undefined && right === undefined, issue)
    if (strengths[kind]) {
      check(typeof amount === 'number' && Number.isFinite(amount), issue)
      result.amount = amount
      if (kind === 'speed')
        check(
          integer(amount, 1, pulses - 1) && end - start >= 2,
          '变速至少两行，步距变化须为正整数且低于每行脉冲数',
        )
      if (kind === 'delay')
        check(integer(amount, 1, 1e9) && end === start + 1, '触发延迟需指定单行和正整数微秒')
      if (kind === 'gain')
        check(amount >= 0 && amount <= 100 && amount !== 1, '曝光倍数应为 0 到 100，且不等于 1')
      if (kind === 'blur')
        check(integer(amount, 1, 256) && w > 1, '模糊半径应为 1 到 256 像素，至少需要两列')
      if (kind === 'noise') check(amount > 0 && amount <= 1e12, issue)
      if (kind === 'relief') check(amount !== 0 && Math.abs(amount) <= 1e12, issue)
    } else check(amount === undefined, issue)
    if (['speed', 'pulse', 'hold', 'delay'].includes(kind))
      check(start > 0, '所选异常需要一个前置采样行')
    check(Object.keys(e).length === Object.keys(result).length, issue)
    return result
  })
  check(
    events.filter(e => e.kind === 'drop').reduce((n, e) => n + e.end - e.start, 0) < h,
    '不能删除全部采集行',
  )
  return {
    schema: scenarioSchema,
    input: layout(ds),
    box,
    settings,
    scale,
    periodUs,
    pulses,
    seed,
    events,
  }
}

export function eventDefaults(
  ds: Dataset,
  box: Bounds,
  k: Fault,
  pulses = 10,
  periodUs = 5000,
): Disturbance {
  const w = box.right - box.left,
    h = box.bottom - box.top
  const n =
    k === 'delay' ? 1 : Math.min(Math.max(1, h - 1), Math.max(k === 'speed' ? 2 : 1, Math.floor(h / 12)))
  const start = Math.max(1, Math.floor((h - n) / 2))
  const result: Disturbance = { kind: k, start, end: start + n }
  if (pixelEvent(k)) {
    const local = k === 'relief' || k === 'noise'
    result.left = local ? Math.floor(0.4 * w) : 0
    result.right = local ? Math.ceil(0.6 * w) : w
  }
  const depth = ds.defaults.height
  const span = depth && depth.high > depth.low ? depth.high - depth.low : 1
  const amount = {
    speed: Math.max(1, Math.floor(pulses / 2)),
    delay: Math.min(1e9, periodUs * 3),
    gain: 4,
    blur: 8,
    noise: Number((span * 0.12).toPrecision(3)),
    relief: Number((-span * 0.28).toPrecision(3)),
  }
  if (Object.hasOwn(amount, k)) result.amount = amount[k as keyof typeof amount]
  return result
}
export function sampleEvents(ds: Dataset, box: Bounds, pulses = 10, periodUs = 5000) {
  const h = box.bottom - box.top
  const kinds = (Object.keys(eventNames) as Fault[]).filter(
    k => applicable(ds, k) && (k !== 'blur' || box.right - box.left > 1),
  )
  check(h >= 40, '综合测试至少需要 40 行')
  return kinds.map((k, i) => {
    const e = eventDefaults(ds, box, k, pulses, periodUs)
    const stride = h / kinds.length
    e.start = Math.floor((i + 0.25) * stride)
    e.end = k === 'delay' ? e.start + 1 : Math.floor((i + 0.75) * stride)
    return e
  })
}

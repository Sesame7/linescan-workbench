import { check, type Location, type Scalar, type Bounds, type Dataset, type Options } from './model.ts'
import type { Scale } from './scale.ts'
import type { Engine } from './data.ts'
import { checkedBox, readWindow, pace, median, type Progress } from './window.ts'
import { checkedPeer, compare, type Peer, type Match } from './compare.ts'
import { blockCenter, compareBlocks, toSource, type BlockPairs } from './blocks.ts'
import { profileBase, trendBase } from './background.ts'
import { components } from './regions.ts'
import { evaluateMask, type Overlap } from './masks.ts'
import { checkedRidge, isRidge, ridgeResponse, type Ridge } from './ridge.ts'

import { checkedModel, predict, type TextureModel } from './texture.ts'
import { sha256 } from './digest.ts'

export const references = {
  model: '像素模型',
  profile: '逐列中位',
  row: '逐行中位',
  plane: '拟合趋势面',
  ridgeX: '横向线纹',
  ridgeY: '纵向线纹',
  fixed: '固定值',
  peer: '参考件',
}
export const signs = { both: '双向', positive: '正偏差', negative: '负偏差' }
export interface SurfaceSpec {
  box: Bounds
  channel: Scalar
  baseline: keyof typeof references
  level?: number
  peer?: Peer
  ridge?: Ridge
  model?: TextureModel
  sign: keyof typeof signs
  tolerance: number | null
  minimum: number
  minValid: number
}
export interface SurfaceJob {
  spec: SurfaceSpec
  settings: Options
  scale: Scale
}
export interface Spot extends Location {
  box: Bounds
  count: number
  mean: number
  peak: number
}
export interface Surface {
  overlap?: Overlap
  maskIssue?: string
  seenTraining?: boolean
  spec: SurfaceSpec
  match?: Match
  blocks?: BlockPairs
  unit: string
  pixelArea?: number
  valid: number
  total: number
  missingLines: number
  inputValid: number
  firstMissing?: Location
  threshold: number
  min: number
  max: number
  mean: number
  rms: number
  spots: Spot[]
  count: number
  flagged: number
  small: number
  delta: Float64Array
  mask: Uint8Array
}
export const surfaceLimit = 8_000_000
export const surfaceUnit = (channel: Scalar, s: Scale, baseline?: SurfaceSpec['baseline']) =>
  baseline === 'model' ? '分' : channel === 'image' ? '灰度' : s.z ? 'mm' : '原始单位'
export const defaultSurface = (): Pick<
  SurfaceSpec,
  'baseline' | 'sign' | 'tolerance' | 'minimum' | 'minValid'
> => ({
  baseline: 'profile',
  sign: 'both',
  tolerance: null,
  minimum: 5,
  minValid: 95,
})
export function checkedSurface(ds: Dataset, q: SurfaceSpec): SurfaceSpec {
  check(
    q && typeof q === 'object' && ds.kind !== 'points' && ds.kind !== 'profile',
    '当前数据不支持表面检测',
  )
  const { channel, baseline, sign, tolerance, minimum, minValid } = q
  check((channel === 'image' || channel === 'height') && ds.defaults[channel], '缺少所需通道')
  check(
    typeof baseline === 'string' &&
      Object.hasOwn(references, baseline) &&
      typeof sign === 'string' &&
      Object.hasOwn(signs, sign),
    '无效的偏差类型',
  )
  const box = checkedBox(ds, q.box, surfaceLimit)
  check(Number.isSafeInteger(minimum) && minimum > 0 && minimum <= surfaceLimit, '最小面积应为正整数')
  check(Number.isFinite(minValid) && minValid >= 0 && minValid <= 100, '最低有效率应在 0 到 100 之间')
  check(tolerance === null || (Number.isFinite(tolerance) && tolerance >= 0), '偏差限不能为负')
  const spec: SurfaceSpec = { box, channel, baseline, sign, tolerance, minimum, minValid }
  if (baseline === 'model') {
    check(
      channel === 'image' && sign === 'positive' && tolerance !== null && tolerance <= 100,
      '像素模型需要图像通道和 0 到 100 分的阈值',
    )
    spec.model = checkedModel(ds, q.model)
  }
  if (baseline === 'fixed') {
    check(Number.isFinite(q.level), '请输入基准值')
    spec.level = q.level
  }
  if (baseline === 'peer') {
    spec.peer = checkedPeer(q.peer!)
    if (spec.peer.block)
      check(
        Math.min(box.right - box.left, box.bottom - box.top) >= spec.peer.block,
        '选区不足一个完整分块',
      )
  }
  if (isRidge(baseline)) spec.ridge = checkedRidge(q.ridge, box, baseline === 'ridgeY')
  return spec
}

export function surfaceStatus(s: Surface) {
  const uncertain = !!s.match?.pass && (s.match.score === null || s.match.score < 0.7)
  const incomplete = uncertain || !s.valid || s.valid * 100 < s.spec.minValid * s.total
  const limited = s.spec.tolerance !== null && !s.spec.model
  const rejected = !uncertain && limited && s.count > 0
  const title = uncertain
    ? '配准待复核'
    : rejected
      ? '超限'
      : incomplete
        ? '测量不完整'
        : !limited
          ? s.count
            ? '有候选'
            : s.spec.model
              ? '未见候选'
              : '未设限'
          : '正常'
  return { title, rejected, incomplete, limited, uncertain }
}
export async function inspectSurface(
  engine: Engine,
  { settings, spec: q, scale }: SurfaceJob,
  progress?: Progress,
): Promise<Surface> {
  const ds = engine.active,
    spec = checkedSurface(ds, q)
  const { box, channel, baseline } = spec
  const unit = surfaceUnit(channel, scale, baseline)
  const mul = channel === 'height' ? (scale.z ?? 1) : 1
  const pixelArea =
    !spec.peer?.block && scale.column && scale.pitch && !(channel === 'height' && (ds.paired || ds.axis))
      ? scale.column * scale.pitch
      : undefined
  const tick = pace(progress)
  const a = await readWindow(engine, box, channel, settings, {
    limit: surfaceLimit,
    coordinates: baseline === 'plane',
    tick,
    from: 0,
    to: 0.24,
  })
  const margin = spec.ridge?.radius ?? 0
  const transverse = baseline === 'ridgeX'
  const abs =
    spec.tolerance === null
      ? new Float64Array(
          spec.peer?.block
            ? Math.ceil(a.width / spec.peer.block) * Math.ceil(a.height / spec.peer.block)
            : a.valid,
        )
      : undefined
  const ridge = spec.ridge
    ? await ridgeResponse(a, baseline === 'ridgeY', spec.ridge, abs, tick)
    : undefined
  let base: (col: number, row: number) => number,
    match: Match | undefined,
    blocks: BlockPairs | undefined
  let seenTraining: boolean | undefined
  if (spec.model) {
    if (engine.singleImage) {
      check(globalThis.crypto?.subtle, '当前页面无法核对训练图，请在本地文件或安全连接下运行')
      const original = await sha256(await engine.singleImage.read())
      seenTraining = spec.model.sources.includes(original.slice(0, 24))
    }
    await predict(a, spec.model, tick)
    base = () => 0
  } else if (ridge) base = () => 0
  else if (baseline === 'peer') {
    const ref = await compare(engine, channel, settings, a, spec.peer!, tick)
    base = ref.base
    match = ref.match
    if (match.block)
      blocks = await compareBlocks(
        a,
        ref.b,
        match,
        !!match.pass && channel === 'height' && !!ds.paired,
        mul,
        tick,
      )
  } else if (baseline === 'fixed') base = () => spec.level! / mul
  else if (baseline === 'plane') base = await trendBase(a, tick)
  else base = await profileBase(a, baseline === 'row', tick)
  const width = blocks?.width ?? a.width,
    delta = blocks ? new Float64Array(blocks.current.length) : a.data,
    total = delta.length
  let valid = 0,
    min = Infinity,
    max = -Infinity,
    mean = 0,
    squares = 0,
    mag = ridge?.mag ?? 0,
    firstMissing: Location | undefined
  for (let k = 0; k < total; k++) {
    if ((k & 65535) === 0) await tick(0.62 + (0.11 * k) / total)
    const col = k % width,
      row = Math.floor(k / width)
    const v = blocks ? blocks.current[k] : delta[k],
      z = blocks ? blocks.reference[k] : base(col, row)
    if (!Number.isFinite(z) || !Number.isFinite(v)) {
      delta[k] = NaN
      const pos = transverse ? row : col
      if (pos >= margin && pos < (transverse ? a.height : width) - margin)
        firstMissing ??= blocks ? blockCenter(blocks, k) : { col: box.left + col, line: box.top + row }
      continue
    }
    const d = blocks ? v - z - blocks.offset : (v - z) * mul
    check(Number.isFinite(d), '偏差超出数值范围')
    if (abs && !ridge) abs[valid] = Math.abs(d)
    delta[k] = d
    valid++
    mag = Math.max(mag, Math.abs(v), Math.abs(z))
    min = Math.min(min, d)
    max = Math.max(max, d)
    mean += (d - mean) / valid
    squares += d * d
  }
  check(Number.isFinite(squares) && Number.isFinite(mean), '统计量超出数值范围')
  const epsilon = Number.EPSILON * 128 * mag * (blocks ? 1 : mul)
  const threshold =
    spec.tolerance ??
    (ridge ? ridge.threshold * mul : valid ? (6 * median(abs!, valid)) / 0.67448975 : NaN)
  const parts = await components(
    delta,
    blocks ? { ...spec, box: { left: 0, right: width, top: 0, bottom: blocks.height } } : spec,
    threshold,
    epsilon,
    tick,
  )
  if (blocks) toSource(blocks, parts.spots)
  const assessment = blocks
    ? ds.annotation
      ? { maskIssue: '分块结果不参与逐像素掩膜核对' }
      : {}
    : await evaluateMask(engine, box, delta, parts.mask)
  await tick(1, true)
  return {
    spec,
    unit,
    match,
    blocks,
    pixelArea,
    total,
    valid,
    inputValid: a.valid,
    missingLines: a.missingLines,
    firstMissing,
    threshold,
    min: valid ? min : NaN,
    max: valid ? max : NaN,
    mean: valid ? mean : NaN,
    rms: Math.sqrt(squares / valid),
    delta,
    ...parts,
    ...assessment,
    seenTraining,
  }
}

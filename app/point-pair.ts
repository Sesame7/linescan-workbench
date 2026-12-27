import {
  check,
  groupLabel,
  inputPoint,
  measuredZ,
  type Dataset,
  type Group,
  type Points,
} from './model.ts'
import type { Engine } from './data.ts'
import { sha256 } from './digest.ts'
import { subset } from './icp.ts'
import type { Vec } from './rigid.ts'

export const poses = { same: '原坐标', auto: '自动配准', anchors: '对应点' }
export type Side = 'current' | 'reference'
export interface RegisterSpec {
  reference: string
  digest: string
  method: keyof typeof poses
  sourceDigest?: string
  anchors?: [number, number][]
  refine?: true
  keep?: number
  tolerance: number | null
  minCoverage: number
}
export const maxPairs = 32
export function checkedRegister(ds: Dataset, q: RegisterSpec) {
  check(ds.kind === 'points' && q && typeof q === 'object', '需要独立点云')
  const { reference, digest, method, tolerance, minCoverage } = q
  const hash = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
  check(
    typeof reference === 'string' && reference.length > 0 && reference.length <= 1024 && hash(digest),
    '参考点云信息不完整',
  )
  check(typeof method === 'string' && Object.hasOwn(poses, method), '无法识别的配准方式')
  check(tolerance === null || (Number.isFinite(tolerance) && tolerance > 0), '距离限应大于零')
  check(
    Number.isFinite(minCoverage) && minCoverage > 0 && minCoverage <= 100,
    '最低覆盖率应大于 0 且不超过 100%',
  )
  const spec: RegisterSpec = { reference, digest, method, tolerance, minCoverage }
  if (method === 'anchors') {
    check(hash(q.sourceDigest), '缺少对应点来源')
    const pairs = q.anchors
    check(
      Array.isArray(pairs) && pairs.length >= 3 && pairs.length <= maxPairs,
      '请在两组点云中选取 3 至 ' + maxPairs + ' 对点',
    )
    check(
      pairs.every(
        pair =>
          Array.isArray(pair) && pair.length === 2 && pair.every(n => Number.isSafeInteger(n) && n >= 0),
      ),
      '对应点索引无效',
    )
    for (const j of [0, 1]) check(new Set(pairs.map(p => p[j])).size === pairs.length, '对应点不能重复')
    spec.sourceDigest = q.sourceDigest
    spec.anchors = pairs.map(p => [p[0], p[1]])
    if (q.refine !== undefined) {
      check(q.refine === true, '精配准设置无效')
      spec.refine = true
    }
  }
  if (method === 'auto' || spec.refine) {
    check(
      typeof q.keep === 'number' && Number.isFinite(q.keep) && q.keep >= 50 && q.keep <= 100,
      '拟合保留率应在 50% 到 100% 之间',
    )
    spec.keep = q.keep
  }
  return spec
}

export interface Measured {
  xyz: Float64Array
  sourceIds?: Uint32Array
  pointOffset?: number
  omitted: number
  name: string
  digest: string
}
export interface PointSample {
  xyz: Float64Array
  ids: Float64Array
  count: number
  omitted: number
  name: string
  digest: string
}
export const rawPoint = (p: Measured, i: number): Vec => [
  p.xyz[i * 3],
  p.xyz[i * 3 + 1],
  p.xyz[i * 3 + 2],
]
function bytes(a: Float64Array | Uint32Array) {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
}
export async function measured(p: Points, name: string): Promise<Measured> {
  check(globalThis.crypto?.subtle, '无法核对点云，请在本地文件或安全连接下运行')
  const { pointOffset } = p
  let xyz = p.xyz
  let sourceIds: Uint32Array | undefined
  if (p.mesh?.edits) {
    const out = new Float64Array(xyz.length)
    const ids = new Uint32Array(xyz.length / 3)
    let j = 0
    for (let i = 0; i < ids.length; i++) {
      const z = measuredZ(p, i)
      if (!Number.isFinite(z)) continue
      out[3 * j] = xyz[3 * i]
      out[3 * j + 1] = xyz[3 * i + 1]
      out[3 * j + 2] = z
      ids[j++] = i
    }
    xyz = out.subarray(0, 3 * j)
    sourceIds = ids.subarray(0, j)
  }
  check(xyz.length, '点云没有原始实测点')
  const hash = await sha256(bytes(xyz))
  const indices = sourceIds ? await sha256(bytes(sourceIds)) : ''
  const digest = await sha256(new TextEncoder().encode([hash, pointOffset ?? 0, indices].join('/')))
  return { name, xyz, sourceIds, pointOffset, digest, omitted: p.total - xyz.length / 3 }
}
export const canBeCloud = (g: Group) => g.kind === 'points' || g.kind === 'table' || !!g.array
export async function readPair(e: Engine, reference: string) {
  const refs = e.groups.filter(g => groupLabel(g) === reference)
  check(refs.length === 1 && canBeCloud(refs[0]), '找不到唯一的参考点云')
  check(refs[0].id !== e.active.id, '请选择另一份点云')
  check(e.points, '当前文件不是点云')
  const ref = await e.select({ id: refs[0].id, mode: refs[0].kind === 'points' ? 'auto' : 'xyz' })
  check(ref.points, '参考文件不能解释为点云')
  const a = await measured(e.points, groupLabel(e.active))
  const b = await measured(ref.points, reference)
  return { a, b }
}
export const previewLimit = 180000
export function sample(p: Measured): PointSample {
  const { xyz, name, digest, omitted } = p,
    count = xyz.length / 3
  const list = subset(count, previewLimit)
  const out = new Float64Array(3 * list.length)
  const ids = new Float64Array(list.length)
  for (let j = 0; j < list.length; j++) {
    const i = list[j]
    ids[j] = inputPoint(p, i)
    for (let k = 0; k < 3; k++) out[3 * j + k] = xyz[3 * i + k]
  }
  return { xyz: out, ids, count, omitted, name, digest }
}
export async function previewPair(e: Engine, reference: string) {
  const { a, b } = await readPair(e, reference)
  return { current: sample(a), reference: sample(b) }
}

export function anchorIndices(p: Measured, spec: RegisterSpec, j: number) {
  return spec.anchors!.map(pair => {
    const id = pair[j] - (p.pointOffset ?? 0)
    const local = p.sourceIds ? p.sourceIds.indexOf(id) : id
    check(local >= 0 && 3 * local < p.xyz.length, '找不到对应的实测点')
    return local
  })
}

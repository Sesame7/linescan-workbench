import { check } from './model.ts'
import { fitRigid, mapped, seeds, type Rigid, type Vec } from './rigid.ts'
import type { Neighborhood, YieldWork } from './neighbors.ts'

export function subset(n: number, limit: number) {
  const count = Math.min(n, limit)
  const ids = new Uint32Array(count)
  // One point per stratum, deterministic jitter avoids repeating sensor phases.
  let seed = 232923
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    ids[i] = n === count ? i : Math.floor(((i + seed / 4294967296) * n) / count)
  }
  return ids
}
function correspondences(
  src: Float64Array,
  dst: Float64Array,
  tree: Neighborhood,
  keep: number,
  limit: number,
) {
  const ids = subset(src.length / 3, limit),
    n = ids.length
  const used = Math.max(3, Math.ceil((n * keep) / 100))
  const distances = new Float64Array(n),
    matches = new Int32Array(n)
  const rank = new Int32Array(n)
  const tmp: Vec = [0, 0, 0]
  const a = new Float64Array(used * 3),
    b = new Float64Array(a.length)
  function score(t: Rigid) {
    for (let j = 0; j < n; j++) {
      mapped(t, src, 3 * ids[j], tmp)
      const index = tree.closest(tmp[0], tmp[1], tmp[2])
      check(index >= 0, '最近点距离超出计算范围')
      distances[j] = tree.squared
      matches[j] = index
      rank[j] = j
    }
    rank.sort((i, j) => distances[i] - distances[j])
    let total = 0
    for (let j = 0; j < used; j++) total += distances[rank[j]]
    check(Number.isFinite(total), '配准误差超出计算范围')
    return Math.sqrt(total / used)
  }
  function solve() {
    for (let j = 0; j < used; j++) {
      const i = rank[j]
      for (let k = 0; k < 3; k++) {
        a[3 * j + k] = src[3 * ids[i] + k]
        b[3 * j + k] = dst[3 * matches[i] + k]
      }
    }
    return fitRigid(a, b)
  }
  return { score, solve, used, total: n }
}

export interface Solution {
  transform: Rigid
  iterations: number
  ambiguous?: boolean
  stalled?: boolean
  before?: number
  after?: number
  used?: number
  total?: number
}

/** Trimmed point-to-point ICP. Refit from the original samples at each iteration
 * so incremental rotations never accumulate scale or orthogonality errors. */
export async function registerICP(
  src: Float64Array,
  dst: Float64Array,
  tree: Neighborhood,
  keep: number,
  tick: YieldWork,
  initial?: Rigid,
): Promise<Solution> {
  check(src.length >= 9 && dst.length >= 9, '配准需要两个非退化点集')
  let size = 0
  const candidates: Rigid[] = []
  if (initial) candidates.push(initial)
  else {
    const start = seeds(src, dst)
    size = start.size
    const quick = correspondences(src, dst, tree, keep, 768)
    const ranked: { pose: Rigid; rms: number }[] = []
    for (const [i, pose] of start.list.entries()) {
      ranked.push({ pose, rms: quick.score(pose) })
      await tick((0.15 * (i + 1)) / start.list.length)
    }
    ranked.sort((a, b) => a.rms - b.rms)
    for (const { pose } of ranked) {
      if (!candidates.some(a => similar(a, pose))) candidates.push(pose)
      if (candidates.length === 3) break
    }
  }
  const sample = correspondences(src, dst, tree, keep, 12000)
  const results: Solution[] = []
  const max = 30
  for (const [i, start] of candidates.entries()) {
    let transform = start
    const before = sample.score(transform)
    let after = before,
      iterations = 0,
      stalled = false
    for (let step = 0; step < max; step++) {
      await tick(0.15 + (0.85 * (i + step / max)) / candidates.length)
      if (after <= size * 1e-13) break
      let next: Rigid
      try {
        next = sample.solve()
      } catch {
        stalled = true
        break
      }
      const loss = sample.score(next)
      if (loss >= after) break
      transform = next
      iterations++
      const converged = after - loss <= after * 1e-8
      after = loss
      if (converged) break
    }
    if (iterations === max) stalled = true
    results.push({
      transform,
      before,
      after,
      iterations,
      stalled,
      used: sample.used,
      total: sample.total,
    })
  }
  results.sort((a, b) => a.after! - b.after!)
  const best = results[0]
  best.ambiguous = results
    .slice(1)
    .some(r => !similar(r.transform, best.transform) && r.after! <= best.after! * 1.05 + size * 1e-9)
  await tick(1)
  return best
}
function similar(a: Rigid, b: Rigid) {
  let d = 0
  for (let i = 0; i < 9; i++) d += (a.rotation[i] - b.rotation[i]) ** 2
  return d < 0.03
}

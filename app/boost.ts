import { check, clamp } from './model.ts'
import { features, bins, scoreUnit, sigmoid } from './texture.ts'
import type { Progress } from './window.ts'
import { pace } from './window.ts'

/** Newton updates to the logistic loss. Small, regularised two-level trees
 * with integer leaves have identical arithmetic at inference and training. */
export function sampleBuffer(size: number) {
  return {
    data: Array.from({ length: features }, () => new Uint8Array(size)),
    weights: new Float64Array(size),
    labels: new Uint8Array(size),
    count: 0,
  }
}
type Samples = ReturnType<typeof sampleBuffer>
const rounds = 48
const regularizer = 2
const gain = (g: number, h: number) => (g * g) / (h + regularizer)
const update = (g: number, h: number) =>
  Math.round(scoreUnit * clamp((0.22 * g) / (h + regularizer), -1, 1))
export async function fitTrees(s: Samples, progress?: Progress) {
  const tick = pace(progress)
  const { data, weights, labels, count: n } = s
  let positives = 0,
    total = 0,
    target = 0
  for (let i = 0; i < n; i++) {
    positives += labels[i]
    total += weights[i]
    if (labels[i]) target += weights[i]
  }
  check(positives >= 16 && n - positives >= 32, '训练至少需要 16 个前景和 32 个背景采样点')
  // Limit negative dominance on sparse masks. The result is a decision score,
  // not a population probability. Per-image sampling fractions are corrected.
  const prior = clamp(target / total, 0.025, 0.5)
  const initial = Math.round(scoreUnit * Math.log(prior / (1 - prior)))
  for (let i = 0; i < n; i++)
    weights[i] *= n * (labels[i] ? prior / target : (1 - prior) / (total - target))
  const score = new Int32Array(n).fill(initial)
  const g = new Float64Array(n),
    h = new Float64Array(n)
  const branch = new Uint8Array(n)
  const gg = new Float64Array(bins * 2),
    hh = new Float64Array(bins * 2)
  const nn = new Uint32Array(bins * 2)
  function split(fork: boolean) {
    const best = [-1, -1],
      cut = [bins - 1, bins - 1],
      leaves = [0, 0, 0, 0]
    const parts = fork ? 2 : 1
    const sums = [0, 0],
      counts = [0, 0],
      curves = [0, 0]
    for (let i = 0; i < n; i++) {
      const p = fork ? branch[i] : 0
      sums[p] += g[i]
      curves[p] += h[i]
      counts[p]++
    }
    for (let p = 0; p < parts; p++) {
      best[p] = gain(sums[p], curves[p]) + 1e-7
      leaves[p * 2] = leaves[p * 2 + 1] = update(sums[p], curves[p])
    }
    for (let j = 0; j < features; j++) {
      gg.fill(0)
      hh.fill(0)
      nn.fill(0)
      const x = data[j]
      for (let i = 0; i < n; i++) {
        const k = x[i] + (fork ? branch[i] * bins : 0)
        gg[k] += g[i]
        hh[k] += h[i]
        nn[k]++
      }
      for (let p = 0; p < parts; p++) {
        let size = 0,
          grad = 0,
          hess = 0
        for (let b = 0; b < bins - 1; b++) {
          const k = p * bins + b
          if (!nn[k]) continue
          size += nn[k]
          grad += gg[k]
          hess += hh[k]
          if (size < 8 || counts[p] - size < 8) continue
          const right = sums[p] - grad,
            rest = curves[p] - hess
          const value = gain(grad, hess) + gain(right, rest)
          if (value > best[p]) {
            best[p] = value
            cut[p] = j * bins + b
            leaves[p * 2] = update(grad, hess)
            leaves[p * 2 + 1] = update(right, rest)
          }
        }
      }
    }
    return { cut, leaves }
  }
  const trees: number[][] = []
  for (let r = 0; r < rounds; r++) {
    await tick(r / rounds)
    for (let i = 0; i < n; i++) {
      const p = sigmoid(score[i] / scoreUnit)
      g[i] = weights[i] * (labels[i] - p)
      h[i] = weights[i] * p * (1 - p)
    }
    const root = split(false).cut[0]
    const input = data[root >> 6]
    for (let i = 0; i < n; i++) branch[i] = Number(input[i] > (root & 63))
    await tick((r + 0.5) / rounds)
    const { cut, leaves } = split(true)
    if (leaves.every(v => !v)) break
    const tree = [root, ...cut, ...leaves]
    for (let i = 0; i < n; i++) {
      const p = branch[i],
        node = cut[p]
      score[i] += leaves[2 * p + Number(data[node >> 6][i] > (node & 63))]
    }
    trees.push(tree)
  }
  check(trees.length, '训练图中没有可分辨的纹理')
  await tick(1, true)
  return { initial, trees, samples: n, foreground: positives }
}

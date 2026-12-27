import { check, message, type Dataset } from './model.ts'
import type { Engine } from './data.ts'
import { layout, compatible } from './source-layout.ts'
import { knownWhite, descriptor, maxImages, type TextureModel } from './texture.ts'
import { fitTrees, sampleBuffer } from './boost.ts'
import { makePlan } from './plan.ts'
import { sha256 } from './digest.ts'
import { components } from './regions.ts'
import { surfaceLimit } from './surface.ts'
import { reference, masksCSV, type MaskSummary } from './masks.ts'
import { readWindow, pace, type Progress } from './window.ts'

function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

/** Explicit, labelled training is isolated from inspection. Never alter the active
 * viewer, mix display settings into the samples, or silently ignore a bad mask. */
export async function train(engine: Engine, ids: number[], progress?: Progress) {
  check(globalThis.crypto?.subtle, '当前页面无法核对训练图，请在本地文件或安全连接下运行')
  check(ids.length >= 2 && ids.length <= maxImages, '请选取 2 至 ' + maxImages + ' 张带掩膜的图像')
  const groups = engine.groups
  check(
    ids.every(i => Number.isSafeInteger(i) && groups[i]?.annotation) && new Set(ids).size === ids.length,
    '请选取有配对掩膜的图像',
  )
  const inputs = ids.slice().sort((a, b) => a - b)
  const tick = pace(progress)
  const quota = Math.min(8192, Math.floor(600000 / ids.length))
  const samples = sampleBuffer(ids.length * quota)
  const areas: number[] = []
  const unique = new Map<string, MaskSummary>(),
    entries: MaskSummary[] = []
  let first: Dataset | undefined,
    white = 0,
    foregroundImages = 0
  for (const [idx, id] of inputs.entries()) {
    const name = [groups[id].path, groups[id].name].filter(Boolean).join('/')
    try {
      const e = await engine.select({ id }),
        ds = e.active
      check(ds.frames === 1 && e.annotatedImage && e.annotation, '需要单张图像和参考掩膜')
      first ??= ds
      white ||= knownWhite(first)
      compatible(layout(first), ds, '首张训练图')
      check(white === knownWhite(ds), '图像满量程不一致')
      const { cols, rows } = ds
      check(cols * rows <= surfaceLimit, '训练图超过 800 万像素')
      const truth = await reference(e)
      const imageHash = await sha256(await e.annotatedImage.read()),
        labelHash = await sha256(truth)
      const item: MaskSummary = { id, name, source: e.annotation.path, cols, rows, imageHash, labelHash }
      entries.push(item)
      const earlier = unique.get(imageHash)
      if (earlier) {
        check(labelHash === earlier.labelHash, '与 ' + earlier.name + ' 同图但标注冲突，请先核对掩膜')
        item.duplicateOf = earlier.name
        item.pixels = earlier.pixels
        item.regions = earlier.regions
        item.box = earlier.box
        continue
      }
      unique.set(imageHash, item)
      const box = { left: 0, top: 0, right: cols, bottom: rows }
      const info = await components(truth, { box, minimum: 1, sign: 'positive' }, 0, 0, async () => {})
      item.pixels = info.flagged
      item.regions = info.count
      item.box = info.spots[0]?.box
      if (info.flagged) foregroundImages++
      for (const s of info.spots) areas.push(s.count)
      const gray = await readWindow(e, box, 'image', ds.defaults, { limit: surfaceLimit })
      const at = descriptor(gray, white)
      const rng = random(parseInt(imageHash.slice(0, 8), 16))
      // Exact stratified sample without replacement. No resampling of rare labels.
      const left = [truth.length - info.flagged, info.flagged]
      const pos = Math.min(left[1], Math.floor(quota / 4))
      const need = [Math.min(left[0], quota - pos), pos]
      const weights = left.map((n, k) => (need[k] ? n / need[k] : 0))
      for (let i = 0; i < truth.length; i++) {
        const label = truth[i]
        if (!need[label] || rng() * left[label]-- >= need[label]) continue
        need[label]--
        const f = at(i)
        const n = samples.count++
        samples.weights[n] = weights[label]
        samples.labels[n] = label
        for (let j = 0; j < f.length; j++) samples.data[j][n] = f[j]
      }
    } catch (err) {
      throw new Error(name + ' · ' + message(err))
    }
    await tick((0.64 * (idx + 1)) / inputs.length)
  }
  check(first && unique.size >= 2, '去重后至少需要两张训练图')
  const model: TextureModel = {
    format: 'texture-1',
    white,
    sources: [...unique.keys()].map(d => d.slice(0, 24)).sort(),
    foregroundImages,
    ...(await fitTrees(
      samples,
      progress ? (n, t) => progress(64 + Math.floor((36 * n) / t), 100) : undefined,
    )),
  }
  areas.sort((a, b) => a - b)
  const minimum = Math.max(1, Math.floor(areas[Math.floor((areas.length - 1) * 0.25)] * 0.2))
  const plan = makePlan(
    first,
    first.defaults,
    {},
    {
      kind: 'surface',
      spec: {
        baseline: 'model',
        model,
        box: { left: 0, top: 0, right: first.cols, bottom: first.rows },
        channel: 'image',
        sign: 'positive',
        minimum,
        tolerance: 50,
        minValid: 95,
      },
    },
  )
  check(new Blob([JSON.stringify(plan, null, 2)]).size <= 65536, '模型超过方案容量')
  return { plan, log: masksCSV(entries), duplicates: entries.length - unique.size }
}

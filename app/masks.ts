import { check, message, type Bounds, type Raster } from './model.ts'
import type { Engine } from './data.ts'
import { decodeImage } from './images.ts'
import { ext } from './catalog.ts'
import { components } from './regions.ts'
import { pace, type Progress } from './window.ts'
import { csvBlob, row } from './csv.ts'
import { sha256 } from './digest.ts'

export type MaskSummary = {
  id: number
  name: string
  source: string
  cols: number
  rows: number
  pixels?: number
  regions?: number
  box?: Bounds
  issue?: string
  imageHash?: string
  labelHash?: string
  duplicateOf?: string
  conflict?: boolean
}
export interface Masks {
  entries: MaskSummary[]
  current?: Uint8Array
}
export interface Overlap {
  hit: number
  extra: number
  missed: number
  clear: number
  unknown: number
  unknownTarget: number
  precision?: number
  recall?: number
  iou?: number
  map: Uint8Array
}
const maxArea = 16777216
export function foreground(r: Raster) {
  const count = r.width * r.height
  check(count <= maxArea, '参考掩膜超过 1,677 万像素')
  const mask = new Uint8Array(count)
  const { data, channels } = r
  for (let i = 0; i < count; i++) {
    const j = i * channels
    if (channels % 2 === 0 && !data[j + channels - 1]) continue
    const value = data[j]
    check(
      Number.isInteger(value) &&
        value >= 0 &&
        (channels < 3 || (value === data[j + 1] && value === data[j + 2])),
      '参考掩膜须为灰度整数图',
    )
    mask[i] = Number(value !== 0 && r.invalid !== value)
  }
  return mask
}
async function reference(e: Engine) {
  const file = e.annotation,
    ds = e.active
  check(file && ds.frames === 1, '此数据没有独立参考掩膜')
  const r = await decodeImage(await file.read(), ext(file.path))
  check(ds.cols === r.width && ds.rows === r.height, '参考掩膜与原图尺寸不符')
  return foreground(r)
}

// Evaluation is strictly downstream of detection. The reference never enters a baseline,
// threshold, calibration, result count or accept/reject decision.
export function overlap(
  truth: Uint8Array,
  cols: number,
  box: Bounds,
  delta: Float64Array,
  detected: Uint8Array,
): Overlap {
  let hit = 0,
    extra = 0,
    missed = 0,
    clear = 0,
    unknown = 0,
    unknownTarget = 0
  const map = new Uint8Array(delta.length)
  for (let y = box.top, i = 0; y < box.bottom; y++) {
    for (let x = box.left; x < box.right; x++, i++) {
      const target = truth[y * cols + x]
      if (!Number.isFinite(delta[i])) {
        unknown++
        if (target) unknownTarget++
        map[i] = 4
      } else if (detected[i]) {
        if (target) {
          hit++
          map[i] = 1
        } else {
          extra++
          map[i] = 2
        }
      } else if (target) {
        missed++
        map[i] = 3
      } else clear++
    }
  }
  const ratio = (d: number) => (d ? hit / d : undefined)
  return {
    hit,
    extra,
    missed,
    clear,
    unknown,
    unknownTarget,
    precision: ratio(hit + extra),
    recall: ratio(hit + missed),
    iou: ratio(hit + extra + missed),
    map,
  }
}
export async function evaluateMask(e: Engine, box: Bounds, delta: Float64Array, detected: Uint8Array) {
  if (!e.annotation) return {}
  try {
    const truth = await reference(e)
    return { overlap: overlap(truth, e.active.cols, box, delta, detected) }
  } catch (err) {
    return { maskIssue: message(err) }
  }
}

function markDuplicates(entries: MaskSummary[]) {
  const grouped = new Map<string, MaskSummary[]>()
  for (const item of entries) {
    if (!item.imageHash) continue
    const list = grouped.get(item.imageHash) ?? []
    if (list.length) item.duplicateOf = list[0].name
    list.push(item)
    grouped.set(item.imageHash, list)
  }
  for (const list of grouped.values()) {
    if (list.length < 2) continue
    const labels = new Set(list.map(item => item.labelHash).filter(Boolean))
    if (labels.size > 1) for (const item of list) if (item.labelHash) item.conflict = true
  }
}
export async function inspectMasks(engine: Engine, all: boolean, progress?: Progress): Promise<Masks> {
  const entries: MaskSummary[] = []
  const groups = engine.groups.filter(g => g.annotation && (all || g.id === engine.active.id))
  check(groups.length, '没有成对的参考掩膜')
  const tick = pace(progress)
  let current: Uint8Array | undefined
  for (const [index, g] of groups.entries()) {
    const item: MaskSummary = {
      id: g.id,
      name: [g.path, g.name].filter(Boolean).join('/'),
      source: g.annotation!,
      cols: 0,
      rows: 0,
    }
    try {
      const e = g.id === engine.active.id ? engine : await engine.select({ id: g.id })
      const { cols, rows } = e.active
      item.cols = cols
      item.rows = rows
      if (e.annotation) item.source = e.annotation.path
      if (all && globalThis.crypto?.subtle && e.annotatedImage) {
        item.imageHash = await sha256(await e.annotatedImage.read())
      }
      const bits = await reference(e)
      if (item.imageHash) item.labelHash = await sha256(bits)
      const box = { left: 0, top: 0, right: cols, bottom: rows }
      const result = await components(bits, { box, minimum: 1, sign: 'positive' }, 0, 0, ratio =>
        tick((index + ratio) / groups.length),
      )
      if (!all) current = bits
      item.pixels = result.flagged
      item.regions = result.count
      item.box = result.spots[0]?.box
    } catch (err) {
      item.issue = message(err)
    }
    entries.push(item)
    await tick((index + 1) / groups.length, true)
  }
  if (all) markDuplicates(entries)
  return { entries, current }
}
export function masksCSV(entries: MaskSummary[]) {
  return csvBlob([
    row([
      'image',
      'mask',
      'width',
      'height',
      'foreground_pixels',
      'connected_components',
      'largest_left',
      'largest_top',
      'largest_right_exclusive',
      'largest_bottom_exclusive',
      'error',
      'original_file_sha256',
      'binary_foreground_sha256',
      'duplicate_of',
      'conflicting_labels',
    ]),
    ...entries.map(
      ({
        name,
        source,
        cols,
        rows,
        pixels,
        regions,
        box,
        issue,
        imageHash,
        labelHash,
        duplicateOf,
        conflict,
      }) =>
        row([
          name,
          source,
          cols,
          rows,
          pixels,
          regions,
          box?.left,
          box?.top,
          box?.right,
          box?.bottom,
          issue,
          imageHash,
          labelHash,
          duplicateOf,
          conflict ? 1 : labelHash ? 0 : undefined,
        ]),
    ),
  ])
}

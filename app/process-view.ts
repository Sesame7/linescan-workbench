import type { Cloud, Dataset, Options } from './model.ts'
import { check, quantiles } from './model.ts'
import type { XY } from './view.ts'
import type { Camera, Pose } from './camera.ts'
import { layout, paintCloud } from './camera.ts'
import { corners, type Part } from './footprint.ts'
import type { Processed } from './processing.ts'
import { fmt } from './ui.ts'

export type Stage = 'raw' | 'clean' | 'level' | 'parts'
export const stages: Record<Stage, string> = { raw: '原始', clean: '去噪', level: '校正', parts: '分区' }
export interface Preview {
  stage: Exclude<Stage, 'raw'> | 'rejects'
  isolated: number
  cloud: Cloud
  /** Preview index → immutable input cloud index. */
  ids: Uint32Array
  colors: Uint8Array
  geometry: ReturnType<typeof layout>
  result: Processed
}
const tints = [
  [59, 207, 183],
  [250, 177, 82],
  [122, 165, 248],
  [243, 126, 138],
  [191, 147, 233],
  [188, 208, 113],
  [91, 198, 228],
  [233, 146, 97],
  [233, 149, 208],
  [127, 216, 151],
]
export function tint(i: number) {
  return i ? tints[(i - 1) % tints.length] : [82, 107, 123]
}
export const dimension = (n: number) => fmt(Math.abs(n) < 1e-10 ? 0 : n, Math.abs(n) < 0.1 ? 4 : 2)
export const signed = (n: number) => (n > 0 ? '+' : '') + dimension(n)
export const partId = (n: number) => String(n).padStart(2, '0')
export function preview(
  source: Cloud,
  result: Processed,
  stage: Preview['stage'],
  isolated: number,
  ds: Dataset,
  settings: Options,
): Preview {
  const n =
    stage === 'rejects'
      ? source.sampled
      : isolated
        ? result.parts[isolated - 1]?.count
        : source.sampled - result.removed
  check(n, '区域内没有有效点')
  const xyz = new Float64Array(n * 3),
    ids = new Uint32Array(n)
  const origin = source.origin ? new Uint32Array(n * 2) : undefined
  const data = stage === 'clean' || stage === 'rejects' ? source.xyz : result.xyz
  const z: number[] = []
  const stride = Math.max(1, Math.floor(n / 50000))
  let j = 0
  for (let i = 0; i < result.labels.length; i++) {
    const label = result.labels[i]
    if ((stage !== 'rejects' && label < 0) || (isolated && label !== isolated)) continue
    ids[j] = i
    if (origin) {
      origin[2 * j] = source.origin![2 * i]
      origin[2 * j + 1] = source.origin![2 * i + 1]
    }
    for (let k = 0; k < 3; k++) xyz[j * 3 + k] = data[i * 3 + k]
    if (j % stride === 0) z.push(data[3 * i + 2])
    j++
  }
  check(n === j, '点云与区域数量不一致')
  const { low, high } = stage === 'clean' ? source : quantiles(z, 0.004, 0.996)
  const cloud: Cloud = { xyz, origin, step: source.step, total: source.total, sampled: n, low, high }
  return {
    stage,
    isolated,
    cloud,
    ids,
    result,
    colors: new Uint8Array(n * 3),
    geometry: layout(cloud, ds, settings),
  }
}
export function colorPreview(
  view: Preview,
  source: Cloud,
  sourceColors: Uint8Array,
  settings: Options,
  selected: number,
) {
  const { cloud, ids, colors, result: r } = view
  if (view.stage === 'level') {
    view.colors = paintCloud(cloud, { ...settings, height: undefined }, false)
    return
  }
  const background = tint(0)
  for (let j = 0; j < ids.length; j++) {
    const i = ids[j]
    if (view.stage === 'rejects') {
      const rejected = r.labels[i] < 0
      const shade =
        sourceColors[3 * i] * 0.05 + sourceColors[3 * i + 1] * 0.18 + sourceColors[3 * i + 2] * 0.06
      colors[3 * j] = rejected ? 255 : 25 + shade
      colors[3 * j + 1] = rejected ? 82 : 46 + shade
      colors[3 * j + 2] = rejected ? 65 : 58 + shade
      continue
    }
    if (view.stage === 'clean') {
      colors[3 * j] = sourceColors[3 * i]
      colors[3 * j + 1] = sourceColors[3 * i + 1]
      colors[3 * j + 2] = sourceColors[3 * i + 2]
      continue
    }
    const id = r.labels[i],
      p = r.parts[id - 1]
    const color = id ? tint(id) : background
    const selectedPart = id === selected && !!id
    let shade = id ? (selectedPart ? 1.04 : selected ? 0.79 : 0.96) : 0.8
    if (settings.shade) {
      let light = source.light
        ? source.light[i] / 160
        : source.rgb?.length
          ? 0.36 + (source.rgb[3 * i] + source.rgb[3 * i + 1] + source.rgb[3 * i + 2]) / 815
          : 1
      light = Math.min(1.25, Math.max(0.6, light))
      if (id && p.high > p.low) {
        const h = (r.xyz[3 * i + 2] - p.low) / (p.high - p.low)
        if (p.high - p.low > r.spacing * 0.1) light *= 0.78 + 0.22 * (p.height < 0 ? 1 - h : h)
      }
      shade *= light
    }
    for (let k = 0; k < 3; k++) colors[3 * j + k] = Math.min(255, Math.round(shade * color[k]))
  }
}

const midpoint = (a: XY, b: XY) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
/** Draw the oriented footprint, the signed excursion to the datum, and non-overlapping labels. */
export function dimensionBox(
  ctx: CanvasRenderingContext2D,
  view: Preview,
  p: Part,
  cam: Camera,
  pose: Pose,
) {
  const { circle } = p
  const rect = circle
      ? Array.from({ length: 96 }, (_, i) => ({
          x: circle.x + 0.5 * circle.diameter * Math.cos((i * Math.PI) / 48),
          y: circle.y + 0.5 * circle.diameter * Math.sin((i * Math.PI) / 48),
        }))
      : corners(p),
    datum = view.result.datum
  const project = (z: number) => rect.map(v => cam.projectPoint(view.geometry.point(v.x, v.y, z), pose))
  const cap = project(datum ? p.height : p.high),
    base = project(datum ? 0 : p.low)
  const middle = midpoint(cap[0], cap[cap.length / 2])
  ctx.save()
  ctx.lineJoin = 'round'
  function path(path: XY[], closed: boolean, weight: number) {
    ctx.beginPath()
    for (const p of path) ctx.lineTo(p.x, p.y)
    if (closed) ctx.closePath()
    ctx.strokeStyle = '#10191fb8'
    ctx.lineWidth = weight + 1.9
    ctx.stroke()
    ctx.strokeStyle = '#ffdc8c'
    ctx.lineWidth = weight
    ctx.stroke()
  }
  const extent = Math.hypot(cap[0].x - base[0].x, cap[0].y - base[0].y)
  if (extent > 3) {
    ctx.setLineDash([5, 4])
    path(base, true, 1.1)
    for (let i = 0; i < cap.length; i += cap.length / 4) path([cap[i], base[i]], false, 1.1)
    ctx.setLineDash([])
  }
  path(cap, true, 1.65)
  const busy: { x: number; y: number; w: number }[] = []
  ctx.font = '600 12px "Segoe UI",sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const chip = (p: XY, text: string) => {
    const w = Math.ceil(ctx.measureText(text).width) + 16
    if (p.x < w / 2 + 6 || p.x > pose.w - w / 2 - 6 || p.y < 18 || p.y > pose.h - 19) return
    if (busy.some(b => Math.abs(p.x - b.x) < (w + b.w) / 2 + 6 && Math.abs(p.y - b.y) < 27)) return
    if ((p.x - w / 2 < 160 && p.y < 55) || (p.x + w / 2 > pose.w - 302 && p.y > pose.h - 65)) return
    busy.push({ x: p.x, y: p.y, w })
    ctx.fillStyle = '#10212df2'
    ctx.strokeStyle = '#ffe0a568'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(p.x - w / 2, p.y - 11, w, 22, 5)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#ffdf99'
    ctx.fillText(text, p.x, p.y + 0.5)
  }
  const edge = (a: number, b: number, value: number) => {
    const m = midpoint(cap[a], cap[b])
    const dx = m.x - middle.x,
      dy = m.y - middle.y
    const l = Math.hypot(dx, dy)
    if (l > 3 && Math.hypot(cap[a].x - cap[b].x, cap[a].y - cap[b].y) > 36)
      chip({ x: m.x + (dx / l) * 19, y: m.y + (dy / l) * 19 }, dimension(value))
  }
  if (circle) {
    const above = cap.reduce((a, b) => (a.y < b.y ? a : b))
    chip({ x: above.x, y: above.y - 18 }, 'Ø ' + dimension(circle.diameter))
  } else {
    edge(0, 1, p.length)
    edge(1, 2, p.width)
  }
  if (pose.w > 420 && Math.hypot(cap[0].x - middle.x, cap[0].y - middle.y) > 41)
    chip(
      middle,
      (datum ? 'ΔH ' + signed(p.height) : 'Z ' + dimension(p.height)) +
        (view.result.axes.unit === 'mm' ? ' mm' : ''),
    )
  ctx.restore()
}

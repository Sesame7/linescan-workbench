import { clamp, type Cloud } from './model.ts'
import type { Part } from './footprint.ts'
import type { Processed } from './processing.ts'
import type { Viewport } from './view.ts'
import { tint } from './process-view.ts'

/** Center the footprint, including the extreme point, without changing the actual acquisition order. */
export function framePart(v: Viewport, p: Part) {
  const a = p.source!
  v.scale = clamp(
    0.84 * Math.min(v.along / (a.last - a.first + 1), v.across / (a.right - a.left + 1)),
    v.minimum,
    Math.max(v.minimum, 6),
  )
  v.line = (a.first + a.last + 1) / 2
  v.col = (a.left + a.right + 1) / 2
  v.constrain()
}
export function membership(c: Cloud, r: Processed, p: Part) {
  const members = new Uint32Array(p.count * 2)
  const origin = c.origin!
  for (let i = 0, j = 0; i < r.labels.length; i++) {
    if (r.labels[i] !== p.id) continue
    members[j++] = origin[2 * i]
    members[j++] = origin[2 * i + 1]
  }
  return members
}
/** Draw actual sample centers only. A downsampled region must never fill an unmeasured gap.
 * Cache the screen mask for both channels and for the frequent readout repaints. */
export function traceOverlay(c: Cloud, r: Processed, p: Part) {
  const members = membership(c, r, p)
  const origin = c.origin!,
    col = origin[2 * p.peak],
    line = origin[p.peak * 2 + 1]
  return sourceOverlay(members, col, line, p.id, c.step)
}
export function sourceOverlay(
  members: Uint32Array,
  col: number,
  line: number,
  region: number,
  step: number,
) {
  const rgb = tint(region)
  const canvas = document.createElement('canvas')
  const g = canvas.getContext('2d')!
  let key = ''
  return (ctx: CanvasRenderingContext2D, v: Viewport) => {
    const id = [v.line, v.col, v.w, v.h, v.scan, v.reverse, v.scale].join('/')
    if (id !== key) {
      key = id
      const w = Math.round(v.w),
        h = Math.round(v.h)
      if (w !== canvas.width || h !== canvas.height) {
        canvas.width = w
        canvas.height = h
      }
      g.clearRect(0, 0, w, h)
      const { x: x0, y: y0 } = v.to(0.5, 0.5)
      const size = Math.max(1, Math.min(v.scale * 0.84, 9))
      const fast = size < 2 && w * h < 16_000_000
      const map = fast ? g.createImageData(w, h) : null
      const a = v.scale * step > 1.5 ? 172 : 112
      g.fillStyle = 'rgba(' + rgb.join(',') + ',.48)'
      for (let i = 0; i < members.length; i += 2) {
        const u = members[i] * v.scale,
          t = members[i + 1] * v.direction * v.scale
        const x = x0 + (v.scan ? t : u),
          y = y0 + (v.scan ? u : t)
        if (x < 0 || x >= w || y < 0 || y >= h) continue
        if (map) {
          const k = ((y | 0) * w + (x | 0)) * 4
          map.data[k] = rgb[0]
          map.data[k + 1] = rgb[1]
          map.data[k + 2] = rgb[2]
          map.data[k + 3] = a
        } else g.fillRect(x - size / 2, y - size / 2, size, size)
      }
      if (map) g.putImageData(map, 0, 0)
    }
    ctx.save()
    ctx.drawImage(canvas, 0, 0)
    const center = v.to(line + 0.5, col + 0.5)
    ctx.beginPath()
    ctx.arc(center.x, center.y, 7, 0, 2 * Math.PI)
    ctx.strokeStyle = '#13232b'
    ctx.lineWidth = 4
    ctx.stroke()
    ctx.strokeStyle = '#ffcf75'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()
  }
}

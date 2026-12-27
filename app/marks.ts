import type { GeometryTool, Result } from './dimensions.ts'
import type { XY, Viewport } from './view.ts'
import type { Axes } from './scale.ts'
import { pointHull } from './hull.ts'

const gold = '#ffce6e'
const edge = '#1a2129bc'
const line = (ctx: CanvasRenderingContext2D, pts: XY[], closed = false, fill = false) => {
  if (pts.length < 2) return
  ctx.beginPath()
  for (const p of pts) ctx.lineTo(p.x, p.y)
  if (closed) ctx.closePath()
  if (fill) {
    ctx.fillStyle = '#ffcc621d'
    ctx.fill()
  }
  stroke(ctx)
}
function stroke(ctx: CanvasRenderingContext2D) {
  ctx.strokeStyle = edge
  ctx.lineWidth = 3.7
  ctx.stroke()
  ctx.strokeStyle = gold
  ctx.lineWidth = 1.8
  ctx.stroke()
}
function dot(ctx: CanvasRenderingContext2D, p: XY) {
  ctx.beginPath()
  ctx.arc(p.x, p.y, 4.3, 0, 2 * Math.PI)
  ctx.fillStyle = '#16242c'
  ctx.fill()
  ctx.strokeStyle = '#ffde94'
  ctx.lineWidth = 2
  ctx.stroke()
}
export function paintMarks(
  ctx: CanvasRenderingContext2D,
  tool: GeometryTool,
  points: XY[],
  cursor?: XY,
) {
  if (!points.length) return
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  if (cursor && tool !== 'plane') {
    ctx.setLineDash([5, 5])
    line(ctx, [points.at(-1)!, cursor])
    ctx.setLineDash([])
  }
  if (!['line', 'circle', 'plane'].includes(tool)) line(ctx, points, tool === 'area', tool === 'area')
  if (tool === 'angle' && points.length === 3) {
    const [a, b, c] = points
    const start = Math.atan2(a.y - b.y, a.x - b.x),
      end = Math.atan2(c.y - b.y, c.x - b.x)
    const radius = Math.min(
      23,
      0.35 * Math.min(Math.hypot(a.y - b.y, a.x - b.x), Math.hypot(c.y - b.y, c.x - b.x)),
    )
    if (radius > 3) {
      ctx.beginPath()
      ctx.arc(b.x, b.y, radius, start, end, Math.sin(end - start) < 0)
      stroke(ctx)
    }
  }
  if (tool === 'plane' && points.length >= 3) {
    line(
      ctx,
      Array.from(pointHull(points), i => points[i]),
      true,
      true,
    )
  }
  for (const p of points) dot(ctx, p)
  ctx.restore()
}
export function paintContacts(
  ctx: CanvasRenderingContext2D,
  v: Viewport,
  slab: import('./slab.ts').Slab,
) {
  if (!slab.contacts || slab.low === slab.high) return
  const pts = slab.contacts.map(p => v.to(p.line + 0.5, p.col + 0.5))
  const crowded = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) < 21
  ctx.save()
  ctx.lineCap = 'round'
  pts.forEach(({ x, y }, i) => {
    const h = crowded ? y + (i ? -13 : 13) : y
    if (crowded)
      line(ctx, [
        { x, y },
        { x, y: h },
      ])
    ctx.beginPath()
    ctx.arc(x, h, 8, 0, 2 * Math.PI)
    ctx.fillStyle = i ? '#854112' : '#074e57'
    ctx.fill()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(x - 3.5, h)
    ctx.lineTo(x + 3.5, h)
    if (i) {
      ctx.moveTo(x, h - 3.5)
      ctx.lineTo(x, h + 3.5)
    }
    ctx.lineWidth = 2
    ctx.stroke()
  })
  ctx.restore()
}
export function paintFit(ctx: CanvasRenderingContext2D, v: Viewport, result: Result, axes: Axes) {
  const map = (p: XY) => v.to(p.y / axes.y + 0.5, p.x / axes.x + 0.5)
  ctx.save()
  if (result.line) line(ctx, result.line.map(map))
  if (result.circle) {
    const { center, radius } = result.circle
    const p = map(center)
    const rx = (radius * v.scale) / (v.scan ? axes.y : axes.x),
      ry = (radius * v.scale) / (v.scan ? axes.x : axes.y)
    ctx.beginPath()
    ctx.ellipse(p.x, p.y, rx, ry, 0, 0, 2 * Math.PI)
    stroke(ctx)
    ctx.beginPath()
    ctx.moveTo(p.x - 6, p.y)
    ctx.lineTo(p.x + 6, p.y)
    ctx.moveTo(p.x, p.y - 6)
    ctx.lineTo(p.x, p.y + 6)
    stroke(ctx)
  }
  ctx.restore()
}

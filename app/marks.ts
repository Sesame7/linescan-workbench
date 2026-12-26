import type { GeometryTool, Result } from './dimensions.ts'
import type { XY, Viewport } from './view.ts'
import type { Axes } from './scale.ts'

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
    const sorted = points.slice().sort((a, b) => a.x - b.x || a.y - b.y)
    const chain = (pts: XY[]) => {
      const hull: XY[] = []
      for (const p of pts) {
        while (hull.length > 1) {
          const a = hull.at(-2)!,
            b = hull.at(-1)!
          if ((b.x - a.x) * (p.y - a.y) > (b.y - a.y) * (p.x - a.x)) break
          hull.pop()
        }
        hull.push(p)
      }
      hull.pop()
      return hull
    }
    line(ctx, [...chain(sorted), ...chain(sorted.reverse())], true, true)
  }
  for (const p of points) dot(ctx, p)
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

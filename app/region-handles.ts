import { clamp, type Bounds } from './model.ts'
import type { Viewport, XY } from './view.ts'

// The pointer is continuous, but the committed box is half-open in source pixels.
// Apply deltas relative to the original grip so a near-edge grab never jumps.
export function boxHandle(view: Viewport, box: Bounds, pt: XY, radius = 6) {
  const { top, bottom, left, right } = box
  const start = view.from(pt)
  const pad = radius / view.scale
  if (
    start.line < top - pad ||
    start.line > bottom + pad ||
    start.col < left - pad ||
    start.col > right + pad
  )
    return
  const lowLine = start.line <= (top + bottom) / 2,
    lowCol = start.col <= (left + right) / 2
  const nearLine = Math.abs(start.line - (lowLine ? top : bottom)) <= pad
  const nearCol = Math.abs(start.col - (lowCol ? left : right)) <= pad
  if (!nearLine && !nearCol) return
  const resize = nearLine && nearCol
  const down = (lowLine === lowCol) !== view.reverse
  const cursor = resize ? (down ? 'nwse-resize' : 'nesw-resize') : 'move'
  return {
    cursor,
    to(p: XY) {
      const pos = view.from(p)
      let dr = Math.round(pos.line - start.line),
        dc = Math.round(pos.col - start.col)
      if (resize)
        return {
          top: lowLine ? clamp(top + dr, 0, bottom - 1) : top,
          bottom: lowLine ? bottom : clamp(bottom + dr, top + 1, view.lines),
          left: lowCol ? clamp(left + dc, 0, right - 1) : left,
          right: lowCol ? right : clamp(right + dc, left + 1, view.cols),
        }
      dr = clamp(dr, -top, view.lines - bottom)
      dc = clamp(dc, -left, view.cols - right)
      return { top: top + dr, bottom: bottom + dr, left: left + dc, right: right + dc }
    },
  }
}

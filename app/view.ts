import {
  clamp,
  lineCount,
  sourceAt,
  type Dataset,
  type Location,
  type Options,
  type Bounds,
  type Scalar,
  type Frame,
} from './model.ts'

export type XY = { x: number; y: number }
export const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y)
export function clientPoint(e: MouseEvent, el: HTMLElement): XY {
  const rect = el.getBoundingClientRect()
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}
const frameLookup = (ds: Dataset) => new Map(ds.listed.map(f => [f.number, f]))
/** Center and bounds are expressed in the original scan. Transpose and reverse affect only projection. */
export class Viewport {
  w = 1
  h = 1
  scale = 1
  line = 0
  col = 0
  scan = false
  reverse = false
  cols: number
  lines: number
  ds: Dataset
  frames: Map<number, Frame>
  constructor(ds: Dataset, options: Options) {
    this.ds = ds
    this.frames = frameLookup(ds)
    this.cols = ds.cols
    this.lines = lineCount(ds)
    this.scan = options.scan
    this.reverse = options.reverse
  }
  get along() {
    return this.scan ? this.w : this.h
  }
  get across() {
    return this.scan ? this.h : this.w
  }
  get fitScale() {
    return Math.min(this.along / this.lines, this.across / this.cols)
  }
  get minimum() {
    return Math.min(1, this.fitScale)
  }
  get maximum() {
    return Math.max(this.fitScale * 8, 64)
  }
  get direction() {
    return this.reverse ? -1 : 1
  }
  get midpoint() {
    return { x: this.w / 2, y: this.h / 2 }
  }
  resize(w: number, h: number) {
    const native = this.scale === 1 && this.fitScale > 1
    const ratio = this.scale / this.fitScale
    this.w = Math.max(w, 1)
    this.h = Math.max(h, 1)
    this.scale = clamp(native ? 1 : this.fitScale * ratio, this.minimum, this.maximum)
    this.constrain()
  }
  fit(initial = false) {
    this.line = this.lines / 2
    this.col = this.cols / 2
    this.scale = this.fitScale
    if (
      initial &&
      this.ds.kind === 'sequence' &&
      (this.ds.frames > 1 || this.ds.streamLines) &&
      this.lines * this.across > 1.4 * this.cols * this.along
    ) {
      this.scale = Math.max(this.minimum, Math.min(1, this.across / this.cols))
      const frame = this.ds.presets === 'out' ? 46 : this.ds.presets === 'in' ? 138 : undefined
      this.line =
        frame && this.frames.has(frame)
          ? (frame - this.ds.first + 0.5) * this.ds.rows
          : this.along / (2 * this.scale)
    }
    this.constrain()
  }
  frameArea(b: Bounds, margin = 0.87, padding = 1) {
    this.line = (b.top + b.bottom) / 2
    this.col = (b.left + b.right) / 2
    this.zoomTo(
      Math.min(
        this.across / (b.right - b.left + 2 * padding),
        this.along / (b.bottom - b.top + 2 * padding),
      ) * margin,
    )
  }
  setAxes(scan: boolean, reverse: boolean) {
    const native = this.scale === 1 && this.fitScale > 1
    const ratio = this.scale / this.fitScale
    this.scan = scan
    this.reverse = reverse
    this.scale = clamp(native ? 1 : this.fitScale * ratio, this.minimum, this.maximum)
    this.constrain()
  }
  constrain() {
    const h = Math.min(this.lines, this.along / this.scale) / 2,
      w = Math.min(this.cols, this.across / this.scale) / 2
    this.line = clamp(this.line, h, this.lines - h)
    this.col = clamp(this.col, w, this.cols - w)
  }
  from(point: XY): Location {
    const x = (point.x - this.w / 2) / this.scale,
      y = (point.y - this.h / 2) / this.scale
    return {
      line: this.line + this.direction * (this.scan ? x : y),
      col: this.col + (this.scan ? y : x),
    }
  }
  pixel(point: XY, clip = false): Location | undefined {
    const { line, col } = this.from(point)
    if (!clip && (line < 0 || line >= this.lines || col < 0 || col >= this.cols)) return
    return {
      line: clamp(Math.floor(line), 0, this.lines - 1),
      col: clamp(Math.floor(col), 0, this.cols - 1),
    }
  }
  to(line: number, col: number): XY {
    const u = (line - this.line) * this.direction * this.scale,
      v = (col - this.col) * this.scale
    return { x: this.w / 2 + (this.scan ? u : v), y: this.h / 2 + (this.scan ? v : u) }
  }
  pan(x: number, y: number) {
    this.line -= ((this.scan ? x : y) * this.direction) / this.scale
    this.col -= (this.scan ? y : x) / this.scale
    this.constrain()
  }
  zoomTo(scale: number, anchor = this.midpoint) {
    const at = this.from(anchor)
    this.scale = clamp(scale, this.minimum, this.maximum)
    const after = this.from(anchor)
    this.line += at.line - after.line
    this.col += at.col - after.col
    this.constrain()
  }
  get area(): Bounds {
    const h = this.along / (2 * this.scale),
      w = this.across / (2 * this.scale)
    return {
      top: Math.max(0, Math.floor(this.line - h)),
      bottom: Math.min(this.lines, Math.ceil(this.line + h)),
      left: Math.max(0, Math.floor(this.col - w)),
      right: Math.min(this.cols, Math.ceil(this.col + w)),
    }
  }
  jump(line: number, autoZoom = true) {
    if (autoZoom && this.along / this.scale > this.ds.rows * 10)
      this.zoomTo(Math.max(this.minimum, this.along / (this.ds.rows * 5)))
    this.line = clamp(line + 0.5, 0, this.lines)
    this.constrain()
  }
  get centerFrame() {
    return sourceAt(this.ds, Math.floor(this.line))
  }
  range(channel: Scalar, settings: Options) {
    const { top, bottom } = this.area
    const lag = channel === 'height' ? settings.offset : 0
    return { start: sourceAt(this.ds, top, lag).frame, end: sourceAt(this.ds, bottom - 1, lag).frame }
  }
}

/** Use one coordinate system for mouse, pen and multitouch. */
export function gesture(
  surface: HTMLCanvasElement,
  signal: AbortSignal,
  events: {
    start?: (pt: XY, e: PointerEvent) => void
    drag: (pt: XY, prev: XY, e: PointerEvent) => void
    hover?: (pt: XY, e: PointerEvent) => void
    finish?: (pt: XY, moved: boolean, e: PointerEvent) => void
    cancel?: () => boolean
    leave?: () => void
    pinch?: (ratio: number, center: XY, pan: XY) => void
    wheel?: (delta: number, pos: XY, e: WheelEvent) => void
  },
) {
  const touches = new Map<number, XY>()
  if (events.cancel)
    document.addEventListener(
      'keydown',
      e => {
        if (e.key !== 'Escape' || !touches.size || !events.cancel?.()) return
        for (const id of touches.keys())
          if (surface.hasPointerCapture(id)) surface.releasePointerCapture(id)
        touches.clear()
        e.preventDefault()
        e.stopPropagation()
      },
      { signal, capture: true },
    )
  let start: XY = { x: 0, y: 0 },
    dragged = false
  function pair() {
    const [a, b] = Array.from(touches.values())
    return { len: distance(a, b), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }
  surface.addEventListener(
    'pointerdown',
    e => {
      if (e.button > 2) return
      const p = clientPoint(e, surface)
      surface.setPointerCapture(e.pointerId)
      touches.set(e.pointerId, p)
      if (touches.size === 1) {
        start = p
        dragged = false
        events.start?.(p, e)
      } else {
        dragged = true
        events.cancel?.()
      }
    },
    { signal },
  )
  surface.addEventListener(
    'pointermove',
    e => {
      const p = clientPoint(e, surface),
        prev = touches.get(e.pointerId)
      if (!prev) {
        if (e.pointerType !== 'touch' && !touches.size) events.hover?.(p, e)
        return
      }
      const before = touches.size >= 2 ? pair() : undefined
      touches.set(e.pointerId, p)
      if (before) {
        const after = pair()
        if (before.len > 1 && after.len > 1)
          events.pinch?.(after.len / before.len, after, { x: after.x - before.x, y: after.y - before.y })
      } else {
        if (distance(p, start) > 3) dragged = true
        events.drag(p, prev, e)
      }
    },
    { signal },
  )
  surface.addEventListener(
    'pointerup',
    e => {
      if (!touches.delete(e.pointerId)) return
      if (!touches.size) events.finish?.(clientPoint(e, surface), dragged, e)
    },
    { signal },
  )
  for (const type of ['pointercancel', 'lostpointercapture'] as const)
    surface.addEventListener(
      type,
      e => {
        if (touches.delete(e.pointerId)) events.cancel?.()
      },
      { signal },
    )
  surface.addEventListener(
    'pointerleave',
    () => {
      if (!touches.size) events.leave?.()
    },
    { signal },
  )
  surface.addEventListener('contextmenu', e => e.preventDefault(), { signal })
  if (events.wheel)
    surface.addEventListener(
      'wheel',
      e => {
        e.preventDefault()
        events.wheel!(e.deltaY * (e.deltaMode === 1 ? 16 : 1), clientPoint(e, surface), e)
      },
      { passive: false, signal },
    )
}

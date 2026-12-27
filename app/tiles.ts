import {
  LRU,
  clamp,
  message,
  recordAt,
  rowsForFrame,
  type TileJob,
  type Scalar,
  type Location,
  type Options,
  type Bounds,
} from './model.ts'
import type { Client } from './client.ts'
import type { Finding } from './inspection.ts'
import type { Viewport } from './view.ts'
import { canvas, setupCanvas } from './ui.ts'

interface Demand {
  job: TileJob
  key: string
  priority: number
}
export interface Overlays {
  corrected?: (p: Location) => number | undefined
  reference?: (ctx: CanvasRenderingContext2D, v: Viewport) => void
  pins?: Location[]
  path?: import('./transect.ts').Segment
  pending?: import('./transect.ts').Segment
  paint?: (ctx: CanvasRenderingContext2D, view: Viewport, channel: Scalar) => void
  review?: { items: Finding[]; selected?: Finding; pick: (line: number, slack: number) => boolean }
  line?: number
  cursor?: Location
  box?: Bounds
  handles?: boolean
  marker?: Location
  indications?: number[]
  indicationsAlong?: boolean
  ranges?: [number, number][]
}
const keyOf = (channel: Scalar, frame: number, bin: number, thumb = false, other = false) =>
  (other ? 'other' : channel) + ':' + frame + ':' + (thumb ? 't' : bin)
const budget = 150 * 1024 * 1024
/** Visible 1024px blocks let 16K-wide lines retain native resolution when zoomed. */
export function blocks(area: Bounds, cols: number, rows: number, bin: number) {
  const size = 1024 * bin,
    rects: Bounds[] = []
  const firstY = Math.max(0, Math.floor(area.top / size) * size)
  const firstX = Math.max(0, Math.floor(area.left / size) * size)
  for (let top = firstY; top < Math.min(area.bottom, rows); top += size) {
    for (let left = firstX; left < Math.min(area.right, cols); left += size) {
      rects.push({ left, top, right: Math.min(cols, left + size), bottom: Math.min(rows, top + size) })
    }
  }
  return rects
}
export class Tiles {
  private view: Viewport
  private client: Client
  private cache = new LRU<ImageBitmap>(budget, b => b.close())
  private thumbs = new LRU<ImageBitmap>(52 * 1024 * 1024, b => b.close())
  private needs: Demand[] = []
  private wanted = new Set<string>()
  private active = false
  private generation = 0
  private closed = false
  private redraw: () => void
  private faults = new Map<string, string>()
  remaining = 0
  failure = ''
  constructor(view: Viewport, client: Client, redraw: () => void) {
    this.view = view
    this.client = client
    this.redraw = redraw
  }
  clear() {
    this.generation++
    this.cache.clear()
    this.thumbs.clear()
    this.needs = []
    this.faults.clear()
  }
  close() {
    this.closed = true
    this.clear()
  }
  private pump(settings: Options) {
    if (this.active || this.closed) return
    const next = this.needs.pop()
    if (!next) return
    const { job, key } = next,
      gen = this.generation
    this.active = true
    this.client
      .call('tile', { job, settings })
      .then(
        bitmap => {
          if (this.closed || gen !== this.generation) {
            bitmap.close()
            return
          }
          const cache = job.thumbnail ? this.thumbs : this.cache
          cache.set(key, bitmap, bitmap.width * bitmap.height * 4)
        },
        err => {
          if (gen === this.generation) this.faults.set(key, message(err))
        },
      )
      .finally(() => {
        this.active = false
        if (!this.closed) this.redraw()
      })
  }
  private get(job: TileJob, priority: number) {
    const { frame, channel, bin, thumbnail } = job
    const key =
      keyOf(channel, frame, bin, thumbnail, job.other) +
      (job.clip ? ':' + job.clip.left + ':' + job.clip.top : '')
    const cache = thumbnail ? this.thumbs : this.cache
    const bitmap = cache.get(key)
    if (bitmap) return bitmap
    if (this.faults.has(key)) {
      if (!thumbnail) this.failure = '第 ' + frame + ' 帧 · ' + this.faults.get(key)
      return
    }
    if (!this.wanted.has(key)) {
      this.wanted.add(key)
      this.needs.push({ job, priority, key })
      if (!thumbnail) this.remaining++
    }
    if (!thumbnail && !job.clip) {
      for (let k = 1; k <= 9; k++) {
        const substitute =
          this.cache.get(keyOf(channel, frame, bin << k, false, job.other)) ||
          (bin >> k > 0 ? this.cache.get(keyOf(channel, frame, bin >> k, false, job.other)) : undefined)
        if (substitute) return substitute
      }
      if (!job.other) return this.thumbs.get(keyOf(channel, frame, 0, true))
    }
  }
  private drawLayer(
    surface: HTMLCanvasElement,
    channel: Scalar,
    settings: Options,
    overlays: Overlays,
    other?: boolean,
  ) {
    const v = this.view,
      { ctx, w, h, ratio } = setupCanvas(surface)
    ctx.clearRect(0, 0, w, h)
    const { cols, ds, lines, scale: s } = v
    const { start, end } = v.range(channel, settings)
    const lag = channel === 'height' ? settings.offset : 0
    const maxScale = Math.min(s * ratio, 1)
    let bin = Math.min(2 ** 20, 2 ** Math.max(0, Math.floor(Math.log2(1 / maxScale))))
    const area = v.area
    const frames = end - start + 1
    const pixelsNeeded = () => Math.ceil(cols / bin) * Math.ceil(ds.rows / bin) * frames
    // The view may show two layers at once. Bound live tiles, not full source frames.
    const maxPixels = (budget * 0.38) / 4
    const visiblePixels = () =>
      Math.min(Math.ceil((area.right - area.left) / bin) + 2048, Math.ceil(cols / bin)) *
      Math.min(Math.ceil((area.bottom - area.top) / bin) + 2048, Math.ceil(ds.rows / bin) * frames)
    while (visiblePixels() > maxPixels) bin *= 2
    const split =
      pixelsNeeded() > maxPixels ||
      Math.max(cols, ds.rows) > 4096 * bin ||
      cols * ds.rows > 4_200_000 * bin * bin
    const center = (start + end) / 2
    const zero = v.to(0, 0)
    const a = v.direction * s
    ctx.save()
    if (v.scan) ctx.transform(0, s, a, 0, zero.x, zero.y)
    else ctx.transform(s, 0, 0, a, zero.x, zero.y)
    ctx.beginPath()
    ctx.rect(0, 0, cols, lines)
    ctx.clip()
    const origin = v.scan ? zero.x : zero.y
    const snap = (y: number) => (Math.round((origin + y * a) * ratio) / ratio - origin) / a
    const originX = v.scan ? zero.y : zero.x
    const snapX = (x: number) => (Math.round((originX + x * s) * ratio) / ratio - originX) / s
    ctx.imageSmoothingEnabled = s * ratio < 1
    ctx.imageSmoothingQuality = 'medium'
    for (let i = start; i <= end; i++) {
      const y = (i - ds.first) * ds.rows - lag
      const frameRows = rowsForFrame(ds, i)
      const y0 = snap(y),
        y1 = snap(y + frameRows)
      if (y1 <= y0) continue
      const has = v.frames.get(i)?.[channel] && (ds.solo == null || ds.solo === i)
      if (has && split) {
        const rects = blocks(
          { ...area, top: area.top - y, bottom: area.bottom - y },
          cols,
          frameRows,
          bin,
        )
        for (const clip of rects) {
          const priority =
            Math.abs(i - center) +
            (Math.abs(v.col - (clip.left + clip.right) * 0.5) +
              Math.abs(v.line - y - (clip.top + clip.bottom) * 0.5)) /
              bin /
              1024
          const img = this.get({ channel, frame: i, bin, other, clip }, priority)
          const x = snapX(clip.left),
            top = snap(y + clip.top)
          const cw = snapX(clip.right) - x,
            ch = snap(y + clip.bottom) - top
          if (img) ctx.drawImage(img, x, top, cw, ch)
          else {
            ctx.fillStyle = '#1a2731'
            ctx.fillRect(x, top, cw, ch)
          }
        }
        continue
      }
      const img = has && this.get({ channel, frame: i, bin, other }, Math.abs(i - center))
      if (img) ctx.drawImage(img, snapX(0), y0, snapX(cols) - snapX(0), y1 - y0)
      else {
        ctx.fillStyle = has ? '#1a2731' : '#32292b'
        ctx.fillRect(0, y0, cols, Math.max(y1 - y0, 1 / s))
        if (!has) {
          ctx.fillStyle = '#c0835f'
          ctx.fillRect(0, y0, cols, 1 / s)
        }
      }
    }
    ctx.restore()
    overlays.reference?.(ctx, v)
    drawOverlay(ctx, v, overlays, channel)
    overlays.paint?.(ctx, v, channel)
  }
  private strip(opts: Options, review: Overlays['review']) {
    const el = canvas('strip'),
      { ctx, w, h } = setupCanvas(el)
    const v = this.view,
      { ds, lines } = v,
      channel = opts.image ? 'image' : 'height'
    const count = ds.last - ds.first + 1
    const step = Math.max(1, Math.ceil(count / Math.min(2000, w)))
    const bin = Math.max(
      1,
      Math.ceil(ds.cols / 96),
      Math.ceil(ds.rows / Math.max(12, Math.min(600, (w * 2) / count))),
    )
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    ctx.transform(0, 1, v.direction, 0, opts.reverse ? w : 0, 0)
    for (let j = 0; j < count; j += step) {
      const i = ds.first + j
      const a = Math.round((j * ds.rows * w) / lines),
        b = Math.round((Math.min((j + step) * ds.rows, lines) * w) / lines)
      const has = v.frames.get(i)?.[channel]
      const img = has && this.get({ channel, frame: i, bin, thumbnail: true }, 1e8 + j)
      if (img) ctx.drawImage(img, 0, a, h, Math.max(b - a, 1))
      else {
        ctx.fillStyle = has ? '#23333c' : '#623b30'
        ctx.fillRect(0, a, h, Math.max(b - a, 1))
      }
    }
    ctx.restore()
    const span = Math.min(1, v.along / v.scale / lines) * w
    const start = (opts.reverse ? 1 - v.line / lines : v.line / lines) * w - span / 2
    ctx.fillStyle = '#050c15a8'
    ctx.fillRect(0, 0, start, h)
    ctx.fillRect(start + span, 0, w, h)
    ctx.strokeStyle = '#67dfbc'
    ctx.lineWidth = 1.7
    ctx.strokeRect(clamp(start + 0.8, 0.8, w - 3), 0.9, Math.max(2, span - 1.6), h - 1.8)
    ctx.fillStyle = '#89efcc'
    for (const u of [start, start + span]) ctx.fillRect(clamp(u - 1.5, 0, w - 3), h * 0.33, 3, h * 0.34)
    if (review) {
      const mark = (f: Finding, active = false) => {
        const x = ((opts.reverse ? lines - f.end : f.start) * w) / lines
        const span = ((f.end - f.start) * w) / lines
        const left = clamp(x - 1, 0, w - 3),
          right = clamp(x + span, 2, w - 2)
        if (active) {
          ctx.fillStyle = '#ffca553d'
          ctx.fillRect(left, 0, Math.max(3, span), h)
          ctx.fillStyle = '#ffe29f'
          ctx.fillRect(left, 0, 2, h)
          ctx.fillRect(right, 0, 2, h)
        } else {
          ctx.fillStyle = f.channel === 'image' ? '#ffc459' : '#ff8b63'
          ctx.fillRect(left, f.channel === 'image' ? 0 : h - 7, Math.max(3, span), 7)
        }
      }
      for (const f of review.items) mark(f)
      if (review.selected) mark(review.selected, true)
    }
  }
  draw(
    panels: { surface: HTMLCanvasElement; channel: Scalar; other?: boolean }[],
    options: Options,
    overlays: Overlays,
    nav: boolean,
  ) {
    this.needs = []
    this.wanted.clear()
    this.remaining = 0
    this.failure = ''
    for (const p of panels) this.drawLayer(p.surface, p.channel, options, overlays, p.other)
    if (nav) {
      this.strip(options, overlays.review)
      canvas('strip').setAttribute('aria-busy', String(this.needs.some(d => d.job.thumbnail)))
    }
    this.needs.sort((a, b) => b.priority - a.priority)
    this.pump(options)
  }
}
function drawOverlay(ctx: CanvasRenderingContext2D, v: Viewport, o: Overlays, channel: Scalar) {
  const { w, h } = v
  function lineAt(line: number, color: string, width = 1, dashed = false) {
    const p = v.to(line + 0.5, 0)
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = width
    if (dashed) ctx.setLineDash([4, 5])
    ctx.beginPath()
    if (v.scan) {
      ctx.moveTo(p.x, 0)
      ctx.lineTo(p.x, h)
    } else {
      ctx.moveTo(0, p.y)
      ctx.lineTo(w, p.y)
    }
    ctx.stroke()
    ctx.restore()
  }
  const selected = o.review?.selected
  if (selected && selected.channel === channel) {
    const band = selected.band
    const p = band ? v.to(v.area.top, band.first) : v.to(selected.start, 0),
      q = band ? v.to(v.area.bottom, band.last + 1) : v.to(selected.end, v.cols)
    ctx.fillStyle = '#ffc15b24'
    ctx.fillRect(p.x, p.y, q.x - p.x, q.y - p.y)
    if (band) {
      ctx.strokeStyle = '#ffba50'
      ctx.strokeRect(p.x, p.y, q.x - p.x, q.y - p.y)
    } else {
      lineAt(selected.start, '#ffba50', 1.5)
      if (selected.end - selected.start > 1) lineAt(selected.end - 1, '#ffba50', 1.5)
    }
  }
  if (o.pins)
    pinDots(
      ctx,
      o.pins.map(p => v.to(p.line + 0.5, p.col + 0.5)),
    )
  if (o.cursor) {
    lineAt(o.cursor.line, '#ffffff90', 1, true)
    const p = v.to(o.cursor.line + 0.5, o.cursor.col + 0.5)
    ctx.strokeStyle = '#ffffff85'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 5])
    ctx.beginPath()
    if (v.scan) {
      ctx.moveTo(0, p.y)
      ctx.lineTo(w, p.y)
    } else {
      ctx.moveTo(p.x, 0)
      ctx.lineTo(p.x, h)
    }
    ctx.stroke()
    ctx.setLineDash([])
  }
  if (o.line != null) {
    lineAt(o.line, '#13231ca1', 3)
    lineAt(o.line, '#72f2c4', 1.6)
  }
  const path = o.pending ?? o.path
  if (path) {
    const a = v.to(path.a.line + 0.5, path.a.col + 0.5)
    const b = v.to(path.b.line + 0.5, path.b.col + 0.5)
    ctx.save()
    const accent = o.pending ? '#ffd171' : '#72f2c4'
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.strokeStyle = '#102626cb'
    ctx.lineWidth = 4
    ctx.stroke()
    ctx.strokeStyle = accent
    ctx.lineWidth = 1.7
    ctx.stroke()
    for (const p of [a, b]) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI)
      ctx.fillStyle = p === a ? accent : '#102626'
      ctx.fill()
      ctx.stroke()
    }
    ctx.restore()
  }
  if (o.box) {
    const box = o.box,
      p = v.to(box.top, box.left),
      end = v.to(box.bottom, box.right)
    ctx.strokeStyle = '#83efd5'
    ctx.lineWidth = 1.5
    ctx.fillStyle = '#45e6b219'
    ctx.fillRect(p.x, p.y, end.x - p.x, end.y - p.y)
    ctx.strokeRect(p.x, p.y, end.x - p.x, end.y - p.y)
    if (o.handles && Math.abs(end.x - p.x) > 14 && Math.abs(end.y - p.y) > 14) {
      ctx.lineWidth = 1
      ctx.strokeStyle = '#116c60'
      ctx.fillStyle = '#dbfff2'
      for (const x of [p.x, end.x])
        for (const y of [p.y, end.y]) {
          ctx.fillRect(x - 3, y - 3, 6, 6)
          ctx.strokeRect(x - 3, y - 3, 6, 6)
        }
    }
    if (o.ranges?.length) {
      const { top, bottom } = v.area
      ctx.fillStyle = '#ffb6377a'
      let previous = -Infinity
      for (const [a, b] of o.ranges) {
        if (b <= top || a >= bottom) continue
        const r = v.to(a, box.left),
          s = v.to(b, box.right)
        const at = Math.floor(v.scan ? Math.min(r.x, s.x) : Math.min(r.y, s.y))
        if (at === previous) continue
        previous = at
        if (v.scan) ctx.fillRect(at, r.y, Math.max(1, Math.abs(s.x - r.x)), s.y - r.y)
        else ctx.fillRect(r.x, at, s.x - r.x, Math.max(1, Math.abs(s.y - r.y)))
      }
    }
    if (o.indications)
      for (const l of o.indications) {
        const a = o.indicationsAlong ? v.to(l + 0.5, box.left) : v.to(box.top, l + 0.5)
        const b = o.indicationsAlong ? v.to(l + 0.5, box.right) : v.to(box.bottom, l + 0.5)
        ctx.strokeStyle = '#ffca5b'
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, b.y)
        ctx.stroke()
      }
  }
  if (o.marker) {
    const p = v.to(o.marker.line + 0.5, o.marker.col + 0.5)
    ctx.fillStyle = '#13241e'
    ctx.strokeStyle = '#96ffdb'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(p.x, p.y, 4.5, 0, 2 * Math.PI)
    ctx.fill()
    ctx.stroke()
  }
}
export function readableRange(view: Viewport, channel: Scalar, opts: Options) {
  const { start, end } = view.ds.streamLines
    ? { start: view.area.top, end: view.area.bottom - 1 }
    : view.range(channel, opts)
  const format = (a: number, b: number) => (a === b ? String(a) : a + '–' + b)
  return opts.reverse ? format(end, start) : format(start, end)
}
export function lineTitle(ds: Viewport['ds'], line: number, offset: number) {
  const loc = recordAt(ds, line, offset)
  return ds.frames > 1 ? '帧 ' + loc.frame + '  ·  行 ' + loc.row : '行 ' + loc.row
}

export function pinDots(ctx: CanvasRenderingContext2D, points: { x: number; y: number }[]) {
  ctx.save()
  ctx.fillStyle = '#ffbf4e'
  ctx.strokeStyle = '#243540'
  ctx.lineWidth = 1.7
  for (const { x, y } of points) {
    ctx.beginPath()
    ctx.arc(x, y, 5, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  }
  ctx.restore()
}

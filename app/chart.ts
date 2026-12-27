import { clamp } from './model.ts'
import { clientPoint, gesture } from './view.ts'
import { canvas, setupCanvas, fmt, $ } from './ui.ts'
import type { Peaks } from './analysis.ts'
import { guidesFor, type Guides } from './profile-tools.ts'

export type Curve = {
  scatter?: 'points' | 'segments'
  values: Float64Array
  mask: Uint8Array | Uint32Array
  axis?: Float64Array
  xName: string
  yName: string
  peaks?: Peaks
  intervals?: [number, number][]
  threshold?: number
}
function niceStep(span: number, divisions: number) {
  const raw = span / Math.max(1, divisions)
  const scale = 10 ** Math.floor(Math.log10(raw))
  const value = raw / scale
  return (value <= 1 ? 1 : value <= 2 ? 2 : value <= 5 ? 5 : 10) * scale
}
export function axisOrder(axis?: Float64Array) {
  if (!axis || axis.length < 2) return 0
  const sign = Math.sign(axis.at(-1)! - axis[0])
  if (!sign || !Number.isFinite(axis[0])) return 0
  for (let i = 1; i < axis.length; i++)
    if (!Number.isFinite(axis[i]) || sign * (axis[i] - axis[i - 1]) <= 0) return 0
  return sign
}
export class Chart {
  private guides?: Guides
  pick?: (index: number, replace?: number) => void
  private locked = false
  private handle?: { slot: number; start: number }
  private element = canvas('chart')
  private curve?: Curve
  private hover = -1
  private lo = 0
  private hi = 1
  private xMin = 0
  private xMax = 1
  private yMin = 0
  private yMax = 1
  private monotone = 0
  private width = 1
  private left = 54
  private drag = false
  private frame = 0
  private observer: ResizeObserver
  private change: (k: number) => void
  constructor(change: (k: number) => void, signal: AbortSignal) {
    this.change = change
    this.observer = new ResizeObserver(() => this.refresh())
    this.observer.observe(this.element)
    signal.addEventListener('abort', () => {
      this.observer.disconnect()
      cancelAnimationFrame(this.frame)
    })
    gesture(this.element, signal, {
      hover: p => {
        this.element.style.cursor = this.handleAt(p.x, p.y) !== -1 ? 'ew-resize' : ''
        this.trace(p.x, p.y)
      },
      leave: () => {
        this.element.style.cursor = ''
        this.select(-1)
      },
      start: (p, e) => {
        this.drag = false
        const slot = e.button === 0 ? this.handleAt(p.x, p.y, e.pointerType === 'touch' ? 14 : 7) : -1
        this.handle = slot === -1 ? undefined : { slot, start: p.x }
        this.trace(p.x, p.y)
      },
      drag: (p, prev) => {
        if (this.handle) {
          if (Math.abs(p.x - this.handle.start) > 3) this.drag = true
          this.trace(p.x, p.y)
        } else if (this.hi - this.lo < this.xMax - this.xMin) {
          this.slide(((prev.x - p.x) / this.width) * (this.hi - this.lo))
          this.drag = true
        } else this.trace(p.x, p.y)
      },
      finish: (p, moved, e) => {
        const held = this.handle
        this.handle = undefined
        if (held && (this.drag || moved)) {
          this.trace(p.x, p.y)
          if (this.drag && this.hover >= 0 && this.hover !== this.guides?.pins[held.slot])
            this.pick?.(this.hover, held.slot)
          this.refresh()
          return
        }
        if (!this.drag) this.trace(p.x, p.y)
        if (
          !moved &&
          !this.drag &&
          this.hover >= 0 &&
          e.button === 0 &&
          p.x >= this.left - 4 &&
          p.x <= this.left + this.width + 4
        )
          this.pick?.(this.hover)
      },
      cancel: () => this.cancelHandle(),
      wheel: (d, p) => this.zoom(Math.exp(clamp(d, -400, 400) * 0.0018), p.x),
      pinch: (factor, p) => this.zoom(1 / factor, p.x),
    })
    this.element.addEventListener(
      'dblclick',
      () => {
        this.lo = this.xMin
        this.hi = this.xMax
        this.refresh()
      },
      { signal },
    )
    this.element.addEventListener(
      'keydown',
      e => {
        if (!this.curve) return
        if (e.key === 'Enter' && this.hover >= 0 && this.pick) {
          this.pick(this.hover)
          e.preventDefault()
          e.stopPropagation()
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          this.select(
            clamp(
              (this.hover < 0 ? Math.floor(this.curve.values.length / 2) : this.hover) +
                (e.key === 'ArrowRight' ? 1 : -1) * (this.monotone || 1),
              0,
              this.curve.values.length - 1,
            ),
          )
          e.preventDefault()
          e.stopPropagation()
        } else if (e.key === '+' || e.key === '-' || e.key === '=') {
          this.zoom(e.key === '-' ? 1.35 : 0.75, this.left + this.width / 2)
          e.preventDefault()
          e.stopPropagation()
        }
      },
      { signal },
    )
    this.element.addEventListener(
      'pointerenter',
      e => {
        if (!e.buttons) {
          const p = clientPoint(e, this.element)
          this.trace(p.x, p.y)
        }
      },
      { signal },
    )
  }
  private handleAt(x: number, y: number, radius = 7) {
    if (
      !this.pick ||
      !this.guides ||
      this.locked ||
      !this.curve ||
      this.curve.scatter ||
      y < 3 ||
      y > this.element.clientHeight - 22
    )
      return -1
    let slot = -1
    this.guides.pins.forEach((pin, i) => {
      const value = this.coord(pin)
      if (value < this.lo || value > this.hi) return
      const d = Math.abs(x - this.left - (this.width * (value - this.lo)) / (this.hi - this.lo))
      if (d <= radius) {
        radius = d
        slot = i
      }
    })
    return slot
  }
  private cancelHandle() {
    if (!this.handle) return false
    this.drag = true
    this.handle = undefined
    this.element.style.cursor = ''
    this.refresh()
    return true
  }
  annotate(guides?: Guides, locked = false) {
    this.cancelHandle()
    this.element.style.cursor = ''
    this.locked = locked
    this.guides = guides
    this.element.classList.toggle('measuring', !!guides)
    this.refresh()
  }
  set(curve?: Curve) {
    this.cancelHandle()
    this.hover = -1
    this.curve = curve
    if (curve) {
      let min = Infinity,
        max = -Infinity
      const { mask, values, axis } = curve
      for (let i = 0; i < values.length; i++)
        if (mask[i] && Number.isFinite(values[i])) {
          if (values[i] < min) min = values[i]
          if (values[i] > max) max = values[i]
        }
      if (!Number.isFinite(min)) {
        this.curve = undefined
        this.refresh()
        return
      }
      const pad = (max - min) * 0.07 || Math.abs(min) * 0.01 || 1
      this.yMin = min - pad
      this.yMax = max + pad
      if (curve.threshold != null) {
        this.yMin = -4
        this.yMax = 104
      }
      this.monotone = axisOrder(axis)
      this.xMin = this.monotone ? Math.min(axis![0], axis!.at(-1)!) : 0
      this.xMax = this.monotone ? Math.max(axis![0], axis!.at(-1)!) : Math.max(1, values.length - 1)
      if (curve.scatter && axis) {
        let lo = Infinity,
          hi = -Infinity
        for (const v of axis) {
          lo = Math.min(lo, v)
          hi = Math.max(hi, v)
        }
        this.monotone = 1
        const pad = (hi - lo) * 0.015 || 1
        this.xMin = lo - pad
        this.xMax = hi + pad
      }
      this.lo = this.xMin
      this.hi = this.xMax
    }
    this.refresh()
  }
  private coord(i: number) {
    return this.monotone ? this.curve!.axis![i] : i
  }
  private relative(x: number) {
    return clamp((x - this.left) / this.width, 0, 1)
  }
  private trace(x: number, y = this.element.clientHeight / 2) {
    if (!this.curve) return
    if (this.curve.scatter && this.curve.axis) {
      let best = -1,
        d2 = Infinity
      const h = this.element.clientHeight - 35
      for (let i = 0; i < this.curve.axis.length; i++) {
        const dx = this.left + (this.width * (this.curve.axis[i] - this.lo)) / (this.hi - this.lo) - x
        if (dx * dx > d2) continue
        const dy = 9 + (h * (this.yMax - this.curve.values[i])) / (this.yMax - this.yMin) - y
        if (dx * dx + dy * dy < d2) {
          best = i
          d2 = dx * dx + dy * dy
        }
      }
      this.select(best)
      return
    }
    const at = this.lo + this.relative(x) * (this.hi - this.lo)
    if (!this.monotone) {
      this.select(clamp(Math.round(at), 0, this.curve.values.length - 1))
      return
    }
    let lo = 0,
      hi = this.curve.values.length - 1
    while (hi - lo > 1) {
      const k = (lo + hi) >> 1
      if ((this.coord(k) - at) * this.monotone < 0) lo = k
      else hi = k
    }
    this.select(Math.abs(at - this.coord(lo)) < Math.abs(at - this.coord(hi)) ? lo : hi)
  }
  select(k: number, linked = false) {
    if (linked && this.handle) return
    if (this.hover === k) return
    this.hover = k
    if (!linked) this.change(k)
    this.refresh()
  }
  private slide(delta: number) {
    const width = this.hi - this.lo
    this.lo = clamp(this.lo + delta, this.xMin, this.xMax - width)
    this.hi = this.lo + width
    this.select(-1)
    this.refresh()
  }
  private zoom(factor: number, anchor: number) {
    if (!this.curve) return
    const r = this.relative(anchor)
    const span = this.xMax - this.xMin,
      width = this.hi - this.lo
    const next = clamp(
      width * factor,
      span / Math.min(512, Math.max(1, this.curve.values.length / 6)),
      span,
    )
    this.lo = clamp(this.lo + (width - next) * r, this.xMin, this.xMax - next)
    this.hi = this.lo + next
    this.trace(anchor)
    this.refresh()
  }
  refresh() {
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0
        this.draw()
      })
  }
  private draw() {
    if ($('graph').hidden) return
    const { ctx, w, h } = setupCanvas(this.element)
    ctx.clearRect(0, 0, w, h)
    const c = this.curve
    if (!c || h < 30) return
    const { values, mask, peaks } = c
    let { yMin, yMax } = this
    if (this.guides?.reference) {
      let lo = yMin,
        hi = yMax
      for (const path of this.guides.paths)
        for (const p of path) {
          lo = Math.min(lo, p.y)
          hi = Math.max(hi, p.y)
        }
      const margin = (hi - lo) * 0.05
      if (lo < yMin) yMin = lo - margin
      if (hi > yMax) yMax = hi + margin
    }
    ctx.font = '11px Consolas, monospace'
    const left = (this.left = Math.max(
      47,
      12 + Math.max(ctx.measureText(fmt(yMin)).width, ctx.measureText(fmt(yMax)).width),
    ))
    const top = 9,
      bottom = h - 26,
      width = (this.width = Math.max(1, w - left - 27)),
      height = Math.max(1, bottom - top)
    const x = (v: number) => left + (width * (v - this.lo)) / (this.hi - this.lo)
    const y = (v: number) => bottom - (height * (v - yMin)) / (yMax - yMin)
    const dy = niceStep(yMax - yMin, Math.max(2, Math.floor(height / 34)))
    let dx = niceStep(this.hi - this.lo, Math.max(2, Math.floor(width / 88)))
    if (!this.monotone) dx = Math.max(dx, 1)
    ctx.lineWidth = 1
    ctx.strokeStyle = '#e4eceb'
    ctx.fillStyle = '#63777f'
    ctx.beginPath()
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    for (let i = 0, v = Math.ceil(yMin / dy) * dy; i < 100 && v <= yMax; i++, v += dy) {
      const t = Math.round(y(v)) + 0.5
      ctx.moveTo(left, t)
      ctx.lineTo(left + width, t)
      ctx.fillText(fmt(+v.toPrecision(9), 5), left - 8, t)
    }
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    for (
      let i = 0, v = Math.ceil(this.lo / dx) * dx;
      i < 140 && v <= this.hi + dx * 0.00001;
      i++, v += dx
    ) {
      const t = Math.round(x(v)) + 0.5
      ctx.moveTo(t, top)
      ctx.lineTo(t, bottom)
      ctx.fillText(fmt(+v.toPrecision(9), 5), t, bottom + 7)
    }
    ctx.stroke()
    ctx.save()
    ctx.beginPath()
    ctx.rect(left - 1, top - 4, width + 2, height + 8)
    ctx.clip()
    let guides = this.guides
    if (guides && this.handle && this.drag && this.hover >= 0) {
      // Only the overlay moves. Commit to the form or ruler on release.
      const pins = guides.pins.slice()
      pins[this.handle.slot] = this.hover
      guides = guidesFor(pins)
    }
    if (guides || c.intervals?.length) {
      ctx.fillStyle = '#e4942021'
      for (const [a, b] of guides?.bands ?? c.intervals ?? []) {
        const start = x(this.coord(a))
        ctx.fillRect(start, top, x(this.coord(b)) - start, height)
      }
    }
    if (c.threshold != null) {
      const cut = y(c.threshold)
      ctx.fillStyle = '#d9892411'
      ctx.fillRect(left, cut, width, bottom - cut)
      ctx.strokeStyle = '#c67421'
      ctx.setLineDash([5, 4])
      ctx.beginPath()
      ctx.moveTo(left, cut)
      ctx.lineTo(left + width, cut)
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.lineWidth = 1.45
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#117b70'
    ctx.fillStyle = '#128273'
    let pen = false
    ctx.beginPath()
    for (let i = 0; i < values.length; i++) {
      if (!mask[i] || !Number.isFinite(values[i])) {
        pen = false
        continue
      }
      const u = x(this.coord(i)),
        v = y(values[i])
      if (c.scatter) {
        if (c.scatter === 'points') ctx.fillRect(u - 1.25, v - 1.25, 2.5, 2.5)
        else if (i % 2) ctx.lineTo(u, v)
        else ctx.moveTo(u, v)
        continue
      }
      if (pen) ctx.lineTo(u, v)
      else ctx.moveTo(u, v)
      if (values.length <= 70 || (!pen && !mask[i + 1])) ctx.fillRect(u - 1.4, v - 1.4, 2.8, 2.8)
      pen = true
    }
    ctx.stroke()
    if (peaks) {
      for (const [ids, color] of [
        [peaks.main, '#0e7a68'],
        [peaks.weak, '#df8520'],
      ] as const) {
        ctx.fillStyle = color
        ctx.strokeStyle = 'white'
        ctx.lineWidth = 1
        for (const i of ids) {
          ctx.beginPath()
          ctx.arc(x(this.coord(i)), y(values[i]), ids === peaks.weak ? 4.2 : 2.8, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        }
      }
    }
    if (guides) {
      const { dots, pins, paths } = guides
      const map = (k: number) => {
        if (!this.monotone) return x(k)
        const i = clamp(Math.floor(k), 0, values.length - 2)
        return x(this.coord(i) + (k - i) * (this.coord(i + 1) - this.coord(i)))
      }
      ctx.lineWidth = 1.6
      ctx.strokeStyle = '#c96c19'
      if (guides.reference) ctx.setLineDash([5, 5])
      for (const path of paths) {
        ctx.beginPath()
        for (const p of path) ctx.lineTo(map(p.x), y(p.y))
        ctx.stroke()
      }
      ctx.lineWidth = 1
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      for (const index of pins) {
        ctx.moveTo(map(index), top)
        ctx.lineTo(map(index), bottom)
      }
      ctx.stroke()
      ctx.setLineDash([])
      if (this.pick && !this.locked) {
        ctx.fillStyle = '#bc6110'
        for (const index of pins) {
          const u = map(index)
          ctx.beginPath()
          ctx.moveTo(u - 4, top - 2)
          ctx.lineTo(u + 4, top - 2)
          ctx.lineTo(u, top + 4)
          ctx.fill()
        }
      }
      const marker = (u: number, v: number, accent: boolean) => {
        ctx.fillStyle = accent ? '#d57615' : 'white'
        ctx.strokeStyle = accent ? 'white' : '#ba6010'
        ctx.lineWidth = 1.9
        ctx.beginPath()
        ctx.arc(map(u), y(v), accent ? 4 : 3.8, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      for (const index of pins) marker(index, values[index], false)
      for (const d of dots) marker(d.x, d.y, true)
    }
    ctx.restore()
    const i = this.hover
    if (i < 0 || i >= values.length) return
    const u = x(this.coord(i))
    if (u < left - 1 || u > left + width + 1) return
    ctx.lineWidth = 1
    ctx.setLineDash([3, 3])
    ctx.strokeStyle = '#408778'
    ctx.beginPath()
    ctx.moveTo(u, top)
    ctx.lineTo(u, bottom)
    ctx.stroke()
    ctx.setLineDash([])
    if (mask[i] && Number.isFinite(values[i])) {
      ctx.fillStyle = '#0d675e'
      ctx.beginPath()
      ctx.arc(u, y(values[i]), 3.5, 0, 2 * Math.PI)
      ctx.fill()
    }
    const label = `${c.xName} ${fmt(this.coord(i), 4)}   ${c.yName} ${mask[i] ? fmt(values[i], c.threshold != null ? 2 : 5) : '—'}${c.threshold != null ? '%' : ''}`
    ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'
    const box = ctx.measureText(label).width + 20
    const pos = clamp(u + box + 18 > w ? u - box - 10 : u + 10, 4, Math.max(4, w - box - 4))
    ctx.fillStyle = '#19323ae8'
    ctx.beginPath()
    ctx.roundRect(pos, top + 1, box, 24, 5)
    ctx.fill()
    ctx.fillStyle = 'white'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, pos + 10, top + 13)
  }
}

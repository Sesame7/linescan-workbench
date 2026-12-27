import { displayFormat } from './locale.ts'
import type { Client } from './client.ts'
import { axisMap } from './laser-axis.ts'
import {
  clamp,
  message,
  rejection,
  lineCount,
  type Dataset,
  type Options,
  type Scalar,
  type Probe,
  type Location,
  type Bounds,
} from './model.ts'
import { $, canvas, fmt, esc, comma, q, btn } from './ui.ts'
import { Viewport, gesture, type XY } from './view.ts'
import { Tiles, readableRange, type Overlays } from './tiles.ts'
import { bindWipe } from './mix.ts'
import { boxHandle } from './region-handles.ts'

export function readout(items: (string | undefined)[]) {
  const html = items
    .filter(Boolean)
    .map(text => '<span>' + text + '</span>')
    .join('')
  $('status').classList.toggle('empty-probe', !html)
  $('probe').innerHTML = html
}
export const pair = (label: string, value: string | number, active = true) =>
  `<em>${esc(label)}</em> <strong${active ? '' : ' class="muted"'}>${esc(String(value))}</strong>`
function reading(label: string, value: string, flags?: number) {
  if (!flags) return pair(label, value)
  if (flags & rejection.absent) return pair(label, '缺测', false)
  let reason = '超出范围'
  if (flags & rejection.x) reason = '坐标无效'
  if (flags & rejection.missing) reason = '无效值'
  if (flags & rejection.invalid) reason = '无效'
  return pair(label, value === '—' ? reason : value + ' · ' + reason, false)
}
export function busy(value = '') {
  $('working').hidden = !value
  q('#working span').textContent = value
}
export function viewError(value = '') {
  $('viewError').hidden = !value
  $('viewError').textContent = value
}
type Callbacks = {
  leave: () => void
  path: (a: Location, b: Location, preview: boolean) => void
  pick: (at: Location, channel: Scalar) => void
  section: (line: number) => void
  region: (box: Bounds) => void
  moved: () => void
  probe: (p: Probe) => void
  fault: (reason: string) => void
}
export class GridView {
  mix: 'split' | 'blend' | 'wipe' = 'split'
  amount = 0.5
  private client: Client
  private requestId = 0
  private running = false
  private layer: Scalar | 'compare' | 'passes' = 'image'
  private panels: { surface: HTMLCanvasElement; channel: Scalar; other?: boolean }[] = []
  private tiles: Tiles
  private handlers: Callbacks
  private observed: ResizeObserver
  private controller = new AbortController()
  private probing = false
  private queued?: Location
  private hoverRevision = 0
  private located = false
  private dragging?: 'section' | 'box' | 'pan' | 'path'
  private origin?: Location
  private draftBox?: Bounds
  private busySince = 0
  private workingTimer = 0
  private stripDelta = 0
  joint = false
  private lastView = ''
  view: Viewport
  settings: Options
  overlays: Overlays = {}
  tool: 'section' | 'region' | 'none' | 'ruler' | 'plane' | 'path' = 'none'

  constructor(client: Client, ds: Dataset, options: Options, callbacks: Callbacks) {
    this.view = new Viewport(ds, options)
    this.settings = options
    this.client = client
    this.handlers = callbacks
    this.tiles = new Tiles(this.view, client, () => this.refresh())
    this.observed = new ResizeObserver(() => this.refresh())
    this.observed.observe($('stage'))
    this.observed.observe(canvas('canvasA'))
    this.bind()
  }
  get ready() {
    return !this.tiles.remaining && !this.tiles.failure
  }
  get failure() {
    return this.tiles.failure
  }
  get ds() {
    return this.view.ds
  }
  get channel(): Scalar {
    return this.layer === 'image' || this.layer === 'passes' ? 'image' : 'height'
  }
  get surfaces() {
    return this.panels
  }
  destroy() {
    this.hide()
    this.controller.abort()
    this.observed.disconnect()
    this.tiles.close()
  }
  hide() {
    this.running = false
    this.draftBox = undefined
    this.dragging = undefined
    this.clearHover()
    cancelAnimationFrame(this.requestId)
    this.requestId = 0
    window.clearTimeout(this.workingTimer)
    this.busySince = 0
    busy()
    $('panels').hidden = true
    $('overview').hidden = true
  }
  show(layer: Scalar | 'compare' | 'passes', initial = false) {
    this.layer = layer
    this.running = true
    btn('frameButton').hidden = false
    const peer = layer === 'passes',
      compare = layer === 'compare' || peer,
      image = layer !== 'height'
    $('panels').hidden = false
    $('panelB').hidden = !compare
    this.overview()
    this.composite('split')
    this.panels = [{ surface: canvas('canvasA'), channel: image ? 'image' : 'height' }]
    if (compare)
      this.panels.push({ surface: canvas('canvasB'), channel: peer ? 'image' : 'height', other: peer })
    this.arrange()
    if (initial) this.view.fit(true)
    this.refresh()
  }
  composite(mode: GridView['mix'], amount = this.amount) {
    const peer = this.layer === 'passes',
      both = peer || this.layer === 'compare'
    this.mix = both ? mode : 'split'
    this.amount = clamp(amount, 0, 1)
    const first = peer ? this.ds.presets.toUpperCase() : this.ds.defaults.image?.rgb ? '原图' : '灰度'
    const other = peer ? this.ds.other!.toUpperCase() + ' · 配准' : this.ds.paired ? '高度 · R' : '高度'
    const panels = $('panels'),
      primary = q('.channel', $('panelA')),
      secondary = q('.channel', $('panelB'))
    const merged = this.mix !== 'split'
    panels.classList.toggle('merged', merged)
    panels.classList.toggle('wipe', this.mix === 'wipe')
    $('wipe').hidden = this.mix !== 'wipe'
    $('wipe').setAttribute('aria-valuenow', String(Math.round(this.amount * 100)))
    panels.style.setProperty('--split', this.amount * 100 + '%')
    canvas('canvasB').style.opacity = this.mix === 'blend' ? String(this.amount) : ''
    primary.hidden = !both
    secondary.hidden = merged
    primary.textContent = merged ? first + (mode === 'wipe' ? ' | ' : ' + ') + other : first
    secondary.textContent = other
    this.refresh()
  }
  changed(resetTiles = true) {
    if (resetTiles) this.tiles.clear()
    this.view.setAxes(this.settings.scan, this.settings.reverse)
    this.refresh()
  }
  private arrange() {
    const s = $('stage')
    const horizontal = this.view.scan
      ? this.view.lines / this.view.cols
      : this.view.cols / this.view.lines
    $('panels').classList.toggle('stacked', horizontal > s.clientWidth / Math.max(1, s.clientHeight))
    const a = canvas('canvasA')
    if (this.view.w !== a.clientWidth || this.view.h !== a.clientHeight)
      this.view.resize(a.clientWidth, a.clientHeight)
  }
  refresh() {
    if (!this.running || this.requestId) return
    this.requestId = requestAnimationFrame(() => {
      this.requestId = 0
      if (!this.running) return
      this.arrange()
      const overlays = this.draftBox
        ? { box: this.draftBox, handles: true, review: this.overlays.review }
        : this.overlays
      this.tiles.draw(this.panels, this.settings, overlays, !$('overview').hidden)
      $('panels').setAttribute('aria-busy', String(this.tiles.remaining > 0))
      if (!this.joint) {
        const zoom = this.view.scale * 100
        $('actual').textContent = fmt(zoom, zoom < 10 ? 1 : 0) + '%'
        btn('zoomIn').disabled = this.view.scale >= this.view.maximum
        btn('zoomOut').disabled = this.view.scale <= this.view.minimum * 1.00001
      }
      const range =
        this.ds.streamLines || (this.ds.frames > 1 && this.ds.solo == null)
          ? (this.ds.streamLines ? '行 ' : '帧 ') +
            readableRange(this.view, this.jumpChannel, this.settings) +
            '  ⌄'
          : ''
      if ($('jumpRange').textContent !== range) $('jumpRange').textContent = range
      const key = this.joint ? JSON.stringify(this.view.area) : ''
      if (key !== this.lastView) {
        this.lastView = key
        this.handlers.moved()
      }
      if (this.tiles.failure) this.handlers.fault(this.tiles.failure)
      if (this.tiles.remaining) {
        if (!this.busySince) {
          this.busySince = performance.now()
          this.workingTimer = window.setTimeout(() => this.refresh(), 260)
        }
        if (performance.now() - this.busySince > 240)
          busy(this.tiles.remaining === 1 ? '读取中' : '读取中 · ' + this.tiles.remaining)
      } else if (this.busySince) {
        window.clearTimeout(this.workingTimer)
        this.busySince = 0
        busy()
      }
    })
  }
  setTool(tool: GridView['tool']) {
    this.tool = tool
    this.draftBox = undefined
    this.dragging = undefined
    for (const c of [canvas('canvasA'), canvas('canvasB')]) c.style.cursor = ''
    this.overlays = { review: this.overlays.review, handles: tool === 'region' || tool === 'plane' }
    $('panels').classList.toggle('selecting', tool !== 'none')
    this.refresh()
  }
  private overview() {
    $('overview').hidden =
      !this.running ||
      (!this.overlays.review && !this.ds.streamLines && (this.ds.frames < 2 || this.ds.solo != null))
  }
  review(value?: Overlays['review']) {
    this.overlays.review = value
    this.overview()
    this.refresh()
  }
  get jumpChannel(): Scalar {
    return this.layer === 'height' ? 'height' : 'image'
  }
  go(line: number, col?: number, autoZoom = true) {
    this.view.jump(line, autoZoom)
    if (col != null) {
      this.view.col = col + 0.5
      this.view.constrain()
    }
    if (this.tool === 'section') this.select(line)
    this.clearHover()
    this.hover({ line, col: col ?? Math.min(this.ds.cols - 1, Math.floor(this.view.col)) }, true)
    this.refresh()
  }
  select(line: number) {
    this.overlays.pins = undefined
    const next = clamp(Math.round(line), 0, this.view.lines - 1)
    this.overlays.line = next
    this.handlers.section(next)
    this.refresh()
  }
  fit() {
    this.view.fit()
    this.clearHover()
    this.refresh()
  }
  zoom(factor: number, anchor?: XY) {
    this.view.zoomTo(this.view.scale * factor, anchor)
    this.clearHover()
    if (anchor) this.hover(this.view.pixel(anchor))
    this.refresh()
  }
  pan(dx: number, dy: number) {
    this.view.pan(dx, dy)
    this.clearHover()
    this.refresh()
  }
  private async inspect() {
    if (this.probing || !this.queued) return
    this.probing = true
    const at = this.queued
    this.queued = undefined
    const revision = this.hoverRevision
    try {
      const p = await this.client.call('probe', {
        at,
        settings: this.settings,
        other: this.layer === 'passes',
      })
      if (revision !== this.hoverRevision || !this.running) return
      const ds = this.ds
      const adjusted = this.overlays.corrected?.(at)
      const stripe = ds.cut?.laser
      const items = [
        stripe
          ? pair(
              '相机帧',
              ds.cut!.first + ds.cut!.box.top + at.line + ds.cut!.lag + this.settings.offset,
            )
          : ds.frames > 1
            ? pair('帧', p.frame)
            : undefined,
        p.sensor?.counter !== undefined && Number.isFinite(p.sensor.counter)
          ? pair(
              ds.recording || ds.raw?.fields || ds.embedded?.us ? '设备行' : '采集帧',
              p.sensor.counter,
            )
          : undefined,
        pair('行', p.row),
        ds.cut?.motion ? pair('源行', fmt(ds.cut.motion.line[at.line], 0)) : undefined,
        pair('列', p.col),
        p.imageFlags !== undefined
          ? reading(
              (p.image?.length ?? 0) > 2 || ds.defaults.image?.rgb
                ? 'RGB'
                : stripe
                  ? '峰值'
                  : ds.cut?.flat
                    ? '校正'
                    : adjusted !== undefined
                      ? '原灰度'
                      : '灰度',
              p.image
                ?.slice(0, 3)
                .map(n => fmt(n))
                .join(' ') ?? '—',
              p.imageFlags,
            )
          : undefined,
        p.rawImage !== undefined ? pair('原灰度', fmt(p.rawImage)) : undefined,
        adjusted !== undefined ? pair('校正', fmt(adjusted)) : undefined,
        p.value !== undefined && this.settings.offset !== 0
          ? pair('R 帧/行', p.depthFrame + '/' + p.depthRow)
          : undefined,
        stripe && p.value !== undefined && Number.isFinite(p.value)
          ? pair(
              stripe.vertical ? '光条列' : '光条行',
              fmt(
                stripe.axis
                  ? axisMap(stripe.axis).position(p.col, p.value)
                  : stripe.zero + stripe.sign * p.value,
                3,
              ),
              p.valid,
            )
          : undefined,
        p.heightFlags !== undefined
          ? reading(
              stripe ? (stripe.axis ? '高度 mm' : '位移 px') : ds.paired ? 'R' : 'Z',
              fmt(p.value, 4),
              p.heightFlags,
            )
          : undefined,
        p.x != null ? pair('X', fmt(p.x, 4), p.valid) : undefined,
        p.y != null ? pair('Y', fmt(p.y, 4), p.valid) : undefined,
        p.other
          ? pair(
              ds.other!.toUpperCase() + ' 帧/行/列',
              p.other.value == null ? '—' : '≈ ' + [p.other.frame, p.other.row, p.other.col].join('/'),
            )
          : undefined,
        p.other?.value != null ? pair('灰度', p.other.value) : undefined,
      ]
      readout(items)
      this.handlers.probe(p)
    } catch (err) {
      if (this.running && revision === this.hoverRevision) this.handlers.fault(message(err))
    } finally {
      this.probing = false
      if (this.queued) void this.inspect()
    }
  }
  hover(at: Location | undefined, located = false) {
    if (!at) {
      this.clearHover()
      return
    }
    this.located = located
    this.overlays.cursor = at
    this.queued = at
    if (!this.probing) void this.inspect()
    this.refresh()
  }
  clearHover() {
    this.located = false
    this.handlers.leave()
    this.hoverRevision++
    this.queued = undefined
    if (this.overlays.cursor) {
      delete this.overlays.cursor
      readout([])
      this.refresh()
    }
  }
  private bind() {
    const signal = this.controller.signal
    bindWipe(this, signal)
    for (const c of [canvas('canvasA'), canvas('canvasB')]) {
      const hit = (p: XY, radius?: number) =>
        this.overlays.handles && this.overlays.box
          ? boxHandle(this.view, this.overlays.box, p, radius)
          : undefined
      let grip: ReturnType<typeof boxHandle>
      const bounds = (p: XY) => grip?.to(p) ?? boxFrom(this.origin!, this.view.pixel(p, true)!)
      gesture(c, signal, {
        start: (p, e) => {
          // An immediately preceding toolbar or panel change may still be awaiting ResizeObserver.
          this.arrange()
          grip = hit(p, e.pointerType === 'touch' ? 12 : 6)
          const at = this.view.pixel(p, !!grip)
          this.origin = at
          const dist =
            this.overlays.line == null || !at
              ? Infinity
              : Math.abs(this.overlays.line - at.line) * this.view.scale
          this.dragging =
            e.button !== 0 || e.altKey
              ? 'pan'
              : this.tool === 'path' && at
                ? 'path'
                : (this.tool === 'region' || this.tool === 'plane') && at
                  ? 'box'
                  : this.tool === 'section' && dist < 11
                    ? 'section'
                    : 'pan'
          this.clearHover()
        },
        drag: (p, prev) => {
          const at = this.view.pixel(p, true)!
          if (this.dragging === 'box' && this.origin) {
            this.draftBox = bounds(p)
            this.refresh()
          } else if (this.dragging === 'path' && this.origin) this.handlers.path(this.origin, at, true)
          else if (this.dragging === 'section') this.select(at.line)
          else this.pan(p.x - prev.x, p.y - prev.y)
        },
        hover: pt => {
          c.style.cursor = hit(pt)?.cursor ?? ''
          this.hover(this.view.pixel(pt))
        },
        cancel: () => {
          if (this.dragging !== 'box') return false
          this.dragging = undefined
          this.draftBox = undefined
          c.style.cursor = ''
          this.refresh()
          return true
        },
        finish: (pt, moved, e) => {
          if (this.draftBox) {
            this.draftBox = undefined
            this.refresh()
          }
          const at = this.view.pixel(pt)
          if (this.dragging === 'path' && this.origin) {
            this.handlers.path(this.origin, moved ? this.view.pixel(pt, true)! : this.origin, false)
          } else if (this.dragging === 'box' && this.origin && moved) {
            this.overlays.pins = undefined
            this.overlays.box = bounds(pt)
            this.overlays.indications = undefined
            this.overlays.ranges = undefined
            this.handlers.region(this.overlays.box)
            this.refresh()
          } else if (!moved && at) {
            if ((this.tool === 'ruler' || this.tool === 'plane') && e.button === 0 && !e.altKey)
              this.handlers.pick(
                at,
                this.mix === 'blend' || (this.mix === 'wipe' && pt.x > this.amount * this.view.w)
                  ? this.channel
                  : (this.panels.find(p => p.surface === c)?.channel ?? this.channel),
              )
            if (this.tool === 'section') this.select(at.line)
            this.hover(at)
          }
          this.dragging = undefined
        },
        leave: () => {
          c.style.cursor = ''
          if (!this.located) this.clearHover()
        },
        pinch: (ratio, pt, pan) => {
          this.dragging = 'pan'
          this.pan(pan.x, pan.y)
          this.zoom(ratio, pt)
        },
        wheel: (d, p, e) => {
          if (e.shiftKey) this.pan(this.view.scan ? -d : 0, this.view.scan ? 0 : -d)
          else this.zoom(Math.exp(-clamp(d, -420, 420) * 0.0017), p)
        },
      })
      c.addEventListener(
        'dblclick',
        e => {
          if (this.tool !== 'none') return
          const pos = { x: e.offsetX, y: e.offsetY }
          if (this.view.scale > 0.999) this.fit()
          else this.zoom(1 / this.view.scale, pos)
        },
        { signal },
      )
    }
    const strip = canvas('strip')
    const line = (pt: XY) =>
      this.view.lines * (this.settings.reverse ? 1 - pt.x / strip.clientWidth : pt.x / strip.clientWidth)
    const navigate = (at: number) => {
      const v = this.view
      if (v.along / v.scale >= v.lines - 0.5) v.jump(at)
      v.line = at
      v.constrain()
      this.clearHover()
      this.refresh()
    }
    gesture(strip, signal, {
      start: pt => {
        const p = line(pt),
          v = this.view
        this.stripDelta =
          Math.abs(p - v.line) < Math.min(v.lines * 0.49, v.along / (v.scale * 2)) ? v.line - p : 0
        if (!this.stripDelta) navigate(p)
      },
      drag: pt => navigate(line(pt) + this.stripDelta),
      finish: (pt, moved) => {
        if (!moved) this.overlays.review?.pick(line(pt), (this.view.lines * 6) / strip.clientWidth)
      },
      wheel: (d, p) => {
        navigate(line(p))
        this.zoom(Math.exp(-d * 0.0015))
      },
    })
  }
}
export function boxFrom(a: Location, b: Location) {
  return {
    top: Math.min(a.line, b.line),
    bottom: Math.max(a.line, b.line) + 1,
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col) + 1,
  }
}
export function sizeText(ds: Dataset) {
  if (ds.kind === 'points') return '原始 ' + comma(ds.totalPoints!) + ' 点'
  const count = lineCount(ds)
  return comma(ds.cols) + ' × ' + comma(count) + (ds.frames < 2 ? '   ' + displayFormat(ds.format) : '')
}

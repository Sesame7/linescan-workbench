import { type Location, type Bounds, clamp, type Section } from './model.ts'
import { location, nearest, type Segment } from './transect.ts'
import type { layout, Camera, Pose } from './camera.ts'
import { $, icon, input, btn } from './ui.ts'
import type { Workspace } from './workspace.ts'
import type { GridView } from './grid.ts'

type Direction = 'row' | 'column' | 'segment'
export class SectionPath {
  direction: Direction = 'row'
  private anchor?: Location
  private ws: Workspace
  private grid: GridView
  private redraw: () => void
  constructor(ws: Workspace, redraw: () => void) {
    this.ws = ws
    this.grid = ws.grid!
    this.redraw = redraw
  }
  reset() {
    this.anchor = undefined
    this.direction = 'row'
  }
  get segment() {
    return this.direction !== 'row' ? this.grid.overlays.path : undefined
  }
  get box(): Bounds {
    return this.ws.mode === 'cloud' && this.ws.scene ? this.ws.scene.scope : this.grid.view.area
  }
  get controls() {
    const column = this.direction === 'column'
    const axes =
      '<select id="axisChoice" aria-label="截面方向"><option value="row">横截面</option><option value="column">纵剖面</option><option value="segment">任意剖线</option></select>'
    return (
      axes +
      (this.direction === 'segment'
        ? '<button id="pathReverse" title="交换起终点" aria-label="交换起终点">反向</button>'
        : `<span class="optional" id="fromFrame"></span><span>${column ? '列' : '行'}</span><div class="join"><button id="rowLess" aria-label="${column ? '前一列' : '前一行'}">${icon('prev')}</button><input type="number" min="0" id="rowNumber" aria-label="${column ? '采样列' : '帧内行'}"><button id="rowMore" aria-label="${column ? '后一列' : '后一行'}">${icon('next')}</button></div>`)
    )
  }
  bind() {
    const el = $<HTMLSelectElement>('axisChoice')
    el.value = this.direction
    el.hidden = !!this.ws.series?.active
    el.onchange = () => this.change(el.value as Direction)
    if (this.direction === 'segment') {
      $('pathReverse').onclick = () => {
        const s = this.segment
        if (s) this.run({ a: s.b, b: s.a })
      }
    } else if (this.direction === 'column') {
      const box = input('rowNumber')
      box.max = String(this.ws.ds.cols - 1)
      box.onkeydown = e => {
        if (e.key === 'Enter') box.blur()
      }
      const shift = (v: number) => {
        const s = this.segment!
        const col = clamp(Math.round(v || 0), 0, this.ws.ds.cols - 1)
        this.run({ a: { line: s.a.line, col }, b: { line: s.b.line, col } })
      }
      box.onchange = () => shift(box.valueAsNumber)
      $('rowLess').onclick = () => shift(this.segment!.a.col - 1)
      $('rowMore').onclick = () => shift(this.segment!.a.col + 1)
    }
  }
  rowInfo() {
    if (this.direction !== 'column' || !this.segment) return
    const col = this.segment.a.col
    input('rowNumber').value = String(col)
    btn('rowLess').disabled = col === 0
    btn('rowMore').disabled = col === this.ws.ds.cols - 1
  }
  private change(mode: Direction) {
    const { top, bottom, left, right } = this.box
    const col = Math.floor((left + right) / 2),
      line = Math.floor((top + bottom) / 2)
    if (this.ws.ruler.profile) this.ws.ruler.close()
    this.reset()
    this.direction = mode
    this.grid.setTool(mode === 'row' ? 'section' : 'path')
    if (mode === 'row') this.grid.overlays.line = line
    else
      this.grid.overlays.path =
        mode === 'column'
          ? { a: { line: top, col }, b: { line: bottom - 1, col } }
          : { a: { line: top, col: left }, b: { line: bottom - 1, col: right - 1 } }
    this.redraw()
  }
  private run(s: Segment) {
    this.anchor = undefined
    this.grid.overlays.path = s
    this.grid.overlays.pending = undefined
    this.ws.measure!.refresh()
    this.grid.refresh()
  }
  load(segment: Segment) {
    this.change('segment')
    this.run(segment)
  }
  draw(a: Location, b: Location, preview: boolean) {
    const column = this.direction === 'column'
    const segment = { a, b: column ? { line: b.line, col: a.col } : b }
    if (preview) {
      this.grid.overlays.pending = segment
    } else if (a.line !== b.line || a.col !== b.col) {
      if (!column || a.line !== b.line) this.run(segment)
      else this.pick(a)
    } else this.pick(a)
    this.grid.refresh()
  }
  pick(at: Location) {
    if (this.direction === 'row') this.grid.select(at.line)
    else if (this.direction === 'column') {
      const { top, bottom } = this.box
      this.run({ a: { line: top, col: at.col }, b: { line: bottom - 1, col: at.col } })
    } else if (this.anchor) this.run({ a: this.anchor, b: at })
    else {
      this.anchor = at
      this.grid.overlays.pending = { a: at, b: at }
      this.grid.refresh()
    }
  }
}

export function sourceColumn(s: Section, k: number, col: number) {
  return s.path ? (s.path.sourceX?.[k] ?? col) : (s.x?.[k] ?? col)
}

export function drawSection3D(
  ctx: CanvasRenderingContext2D,
  ws: Workspace,
  s: Section,
  transform: ReturnType<typeof layout>['point'],
  camera: Camera,
  pose: Pose,
) {
  const { pitch, step } = ws.settings
  const range = ws.scene!.scope
  const measured = !!(s.path ? s.path.sourceX : s.x)
  function project(k: number) {
    if (!s.valid[k]) return
    const { col, line } = location(s, k)
    if (line < range.top || line >= range.bottom || col < range.left || col >= range.right) return
    const x = measured ? sourceColumn(s, k, col) : col * step
    if (!Number.isFinite(x)) return
    return camera.projectPoint(transform(x, pitch * line, s.values[k]), pose)
  }
  const stride = Math.max(1, Math.ceil(s.values.length / 15000))
  ctx.beginPath()
  ctx.lineCap = 'round'
  let prev = -1
  // Isolated returns are dots, never a continuous line through a gap.
  for (let i = 0; i < s.values.length; i += stride) {
    let k = i
    while (k < Math.min(i + stride, s.values.length) && !s.valid[k]) k++
    if (k >= Math.min(i + stride, s.values.length)) continue
    const pos = project(k)
    if (!pos) continue
    if (prev === k - 1 && k > 0) ctx.lineTo(pos.x, pos.y)
    else {
      ctx.moveTo(pos.x, pos.y)
      ctx.lineTo(pos.x + 0.05, pos.y)
    }
    prev = k
  }
  ctx.lineWidth = 4
  ctx.strokeStyle = '#081824bc'
  ctx.stroke()
  ctx.lineWidth = 1.8
  ctx.strokeStyle = '#8affdf'
  ctx.stroke()
  const hover = ws.grid!.overlays.marker
  if (!hover) return
  const target = project(nearest(s, hover))
  if (!target) return
  ctx.beginPath()
  ctx.arc(target.x, target.y, 5.5, 0, Math.PI * 2)
  ctx.fillStyle = '#ffb347'
  ctx.fill()
  ctx.strokeStyle = 'white'
  ctx.lineWidth = 2
  ctx.stroke()
}

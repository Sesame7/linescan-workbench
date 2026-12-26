import { Camera, paintCloud, positions, type Preset } from './camera.ts'
import { renderer } from './renderer.ts'
import { gesture, clientPoint, type XY } from './view.ts'
import type { Workspace } from './workspace.ts'
import { clamp, message, recordAt, type Cloud } from './model.ts'
import { $, btn, all, canvas, fmt, comma, pressed, download, setupCanvas, toast } from './ui.ts'
import { busy, readout, viewError, pair } from './grid.ts'
import { aborted } from './client.ts'

export function plyBlob(cloud: Cloud, colors: Uint8Array, ws?: Pick<Workspace, 'ds' | 'settings'>) {
  const { xyz, origin } = cloud,
    n = xyz.length / 3
  const source = origin && ws
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment LineScan Workbench - visible selection, coordinates in source units',
    origin
      ? 'comment y = scan_line * line_pitch, z = measured value'
      : 'comment XYZ coordinates as imported',
    'comment sampling_step ' + cloud.step,
    ...(source
      ? [
          'comment line_pitch ' + source.settings.pitch + ' (display parameter, no unit conversion)',
          'comment height_offset_lines ' + source.settings.offset,
          'comment x = ' +
            (source.ds.paired || source.ds.axis
              ? 'measured coordinate'
              : 'column * ' + source.settings.step),
          'comment height_frame and height_row identify the range source, zero-based rows and columns',
        ]
      : []),
    'element vertex ' + n,
    'property double x',
    'property double y',
    'property double z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    ...(origin ? ['property uint column', 'property uint scan_line'] : []),
    ...(source ? ['property uint height_frame', 'property uint height_row'] : []),
    'end_header',
    '',
  ].join('\n')
  const bytes = new ArrayBuffer(n * (source ? 43 : origin ? 35 : 27)),
    view = new DataView(bytes)
  let pos = 0
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      view.setFloat64(pos, xyz[i * 3 + j], true)
      pos += 8
    }
    for (let j = 0; j < 3; j++) view.setUint8(pos++, colors[i * 3 + j])
    if (origin) {
      view.setUint32(pos, origin[i * 2], true)
      view.setUint32(pos + 4, origin[i * 2 + 1], true)
      pos += 8
      if (source) {
        const r = recordAt(source.ds, origin[i * 2 + 1], source.settings.offset)
        view.setUint32(pos, r.frame, true)
        view.setUint32(pos + 4, r.row, true)
        pos += 8
      }
    }
  }
  return new Blob([header, bytes], { type: 'application/octet-stream' })
}
export class Scene {
  private ws: Workspace
  private surface: HTMLCanvasElement
  private renderer?: ReturnType<typeof renderer>
  private cloud?: Cloud
  private colors?: Uint8Array
  private camera?: Camera
  private loader?: AbortController
  private refreshId = 0
  private pickId = 0
  private observer: ResizeObserver
  private controller = new AbortController()
  private recalcTimer = 0
  private active = false
  private positionKey = ''
  private lastPose?: ReturnType<Camera['pose']>
  rgb: boolean
  size = 1
  constructor(ws: Workspace) {
    this.ws = ws
    this.rgb = !!ws.ds.hasColors
    // A fresh canvas also permits switching between hardware and software after a context loss.
    const old = canvas('sceneCanvas')
    this.surface = old.cloneNode() as HTMLCanvasElement
    old.replaceWith(this.surface)
    this.bind()
    this.observer = new ResizeObserver(() => this.refresh())
    this.observer.observe(this.surface)
  }
  get range() {
    return this.cloud
  }
  get nativeColors() {
    return !!(this.cloud?.rgb || this.cloud?.texture) && this.rgb
  }
  get loaded() {
    return !!this.cloud && !!this.colors && !this.loader && this.positionKey === this.changed().key
  }
  private changed() {
    const { grid, settings } = this.ws
    const area = grid?.view.area ?? { top: 0, bottom: 0, left: 0, right: 0 }
    const { pitch, step, floor, ceiling, missing, offset, scan, reverse } = settings
    const key = JSON.stringify({ area, pitch, step, floor, ceiling, missing, offset, scan, reverse })
    return { area, key }
  }
  async show() {
    this.active = true
    const ws = this.ws
    const { area, key } = this.changed()
    if (this.cloud && this.positionKey === key) {
      this.recolor()
      return
    }
    this.loader?.abort()
    const token = new AbortController()
    this.loader = token
    this.cloud = undefined
    this.colors = undefined
    this.camera = undefined
    this.lastPose = undefined
    this.surface.style.visibility = 'hidden'
    $('triad').hidden = true
    $('cloudStats').hidden = true
    $('cloudStats').textContent = ''
    $('zoomBar').hidden = true
    $('scene').setAttribute('aria-busy', 'true')
    viewError()
    busy('生成点云')
    try {
      const cloud = await ws.client.call(
        'cloud',
        { area, settings: ws.settings },
        token.signal,
        (n, total) => busy('生成点云 · ' + Math.floor((n * 100) / total) + '%'),
      )
      if (token.signal.aborted) return
      this.renderer ??= renderer(this.surface)
      this.cloud = cloud
      this.positionKey = key
      this.camera = new Camera(positions(cloud, ws.ds, ws.settings))
      this.surface.style.visibility = 'visible'
      $('triad').hidden = false
      this.recolor()
    } catch (err) {
      if (!aborted(err) && !token.signal.aborted) viewError(message(err))
    } finally {
      if (this.loader === token) {
        this.loader = undefined
        busy()
        $('scene').setAttribute('aria-busy', 'false')
      }
    }
  }
  recolor() {
    if (!this.cloud || !this.camera) return
    this.colors = paintCloud(this.cloud, this.ws.settings, this.rgb)
    this.renderer!.update(this.camera.vertices, this.colors)
    this.camera.size = this.size
    this.ws.legend()
    $('zoomBar').hidden = false
    $('cloudStats').hidden = false
    const missing = this.rgb ? this.cloud.texture?.unmatched : 0
    $('cloudStats').textContent =
      (this.cloud.step > 1 ? '抽样 ' : '') +
      comma(this.cloud.sampled) +
      ' 点' +
      (missing ? ' · ' + comma(missing) + ' 无图像' : '')
    this.refresh()
  }
  update() {
    if (!this.active) return
    window.clearTimeout(this.recalcTimer)
    if (this.cloud && this.positionKey === this.changed().key) this.recolor()
    else this.recalcTimer = window.setTimeout(() => void this.show(), 85)
  }
  hide() {
    this.active = false
    $('scene').setAttribute('aria-busy', 'false')
    this.loader?.abort()
    this.loader = undefined
    window.clearTimeout(this.recalcTimer)
    cancelAnimationFrame(this.refreshId)
    this.refreshId = 0
    cancelAnimationFrame(this.pickId)
    this.pickId = 0
    busy()
    viewError()
  }
  destroy() {
    this.hide()
    this.controller.abort()
    this.observer.disconnect()
    this.renderer?.destroy()
  }
  private bind() {
    const signal = this.controller.signal,
      c = this.surface
    let pan = false
    gesture(c, signal, {
      start: (_, e) => {
        pan = e.button !== 0 || e.shiftKey
        readout([])
      },
      drag: (p, prev) => {
        const dx = p.x - prev.x,
          dy = p.y - prev.y
        if (!this.camera) return
        if (pan) {
          this.camera.panX += dx
          this.camera.panY += dy
        } else this.camera.rotate(dx * 0.006, -dy * 0.006)
        this.refresh()
      },
      wheel: (d, p) => this.zoom(Math.exp(-clamp(d, -420, 420) * 0.0017), p),
      pinch: (ratio, p, delta) => {
        if (!this.camera) return
        this.camera.panX += delta.x
        this.camera.panY += delta.y
        this.zoom(ratio, p)
      },
      hover: p => this.requestPick(p),
      finish: (p, moved, e) => {
        if (
          !moved &&
          e.button === 0 &&
          !pan &&
          this.ws.ruler.active &&
          this.loaded &&
          this.camera &&
          this.lastPose &&
          this.cloud
        ) {
          const k = this.camera.pick(p, this.lastPose)
          if (k >= 0) this.ws.ruler.pickCloud(k, this.cloud)
          else toast('未选中点云中的点')
        }
        if (!moved) this.requestPick(p)
      },
      leave: () => {
        cancelAnimationFrame(this.pickId)
        this.pickId = 0
        readout([])
      },
    })
    c.addEventListener(
      'dblclick',
      e => {
        if (!this.camera || !this.lastPose || this.ws.ruler.active) return
        const k = this.camera.pick(clientPoint(e, c), this.lastPose)
        const origin = this.cloud?.origin
        if (k < 0 || !origin) {
          this.fit()
          return
        }
        this.ws.setMode(this.ws.ds.defaults.image ? 'compare' : 'height')
        this.ws.grid!.go(origin[k * 2 + 1], origin[k * 2])
      },
      { signal },
    )
    c.addEventListener(
      'webglcontextlost',
      e => {
        e.preventDefault()
        viewError('图形上下文已中断，等待恢复')
      },
      { signal },
    )
    c.addEventListener(
      'webglcontextrestored',
      () => {
        if (signal.aborted) return
        this.renderer = renderer(c)
        viewError()
        this.recolor()
      },
      { signal },
    )
    for (const el of all('button[data-camera]'))
      el.addEventListener(
        'click',
        () => {
          this.camera?.preset(el.dataset.camera as Preset)
          this.refresh()
        },
        { signal },
      )
  }
  private requestPick(p: XY) {
    if (this.pickId) return
    this.pickId = requestAnimationFrame(() => {
      this.pickId = 0
      if (!this.active || !this.lastPose || !this.cloud || !this.camera) return
      const k = this.camera.pick(p, this.lastPose)
      if (k < 0) {
        readout([])
        return
      }
      const { xyz, origin } = this.cloud
      const line = origin?.[k * 2 + 1],
        col = origin?.[k * 2]
      const ds = this.ws.ds
      const src = line != null ? recordAt(ds, line, this.ws.settings.offset) : undefined
      if (line != null && col != null && src)
        this.ws.latest = {
          line,
          col,
          frame: src.frame,
          row: src.row,
          depthFrame: src.frame,
          depthRow: src.row,
        }
      readout([
        src && ds.frames > 1 ? pair(ds.paired ? 'R 帧' : '帧', src.frame) : undefined,
        src ? pair('行', src.row) : undefined,
        col != null ? pair('列', col) : undefined,
        pair('X', fmt(xyz[3 * k], 4)),
        pair('Y', fmt(xyz[3 * k + 1], 4)),
        pair(ds.paired ? 'R' : 'Z', fmt(xyz[3 * k + 2], 4)),
      ])
    })
  }
  drawMeasures() {
    const surface = canvas('sceneMeasure')
    const camera = this.camera,
      pose = this.lastPose
    surface.hidden = !this.ws.ruler.active || !this.active || !camera || !pose
    if (surface.hidden || !camera || !pose) return
    const { ctx, w, h } = setupCanvas(surface)
    ctx.clearRect(0, 0, w, h)
    this.ws.ruler.paintCloud(ctx, i => camera.project(i, pose))
  }
  private refresh() {
    if (this.refreshId || !this.active) return
    this.refreshId = requestAnimationFrame(() => {
      this.refreshId = 0
      const cam = this.camera,
        c = this.surface
      if (!cam || !this.renderer || !c.clientWidth || !c.clientHeight) return
      const pose = cam.pose(c.clientWidth, c.clientHeight)
      this.lastPose = pose
      this.renderer.draw(pose)
      this.drawMeasures()
      $('actual').textContent = fmt(cam.zoom * 100, 0) + '%'
      btn('zoomIn').disabled = cam.zoom >= 80
      btn('zoomOut').disabled = cam.zoom <= 0.0701
      for (const el of all('button[data-camera]')) pressed(el, cam.view === el.dataset.camera)
      this.triad(pose.matrix)
    })
  }
  private triad(m: Float32Array) {
    const { ctx, w, h } = setupCanvas(canvas('triad'))
    const mid = w / 2,
      ds = this.ws.ds,
      opts = this.ws.settings,
      grid = ds.kind !== 'points'
    ctx.clearRect(0, 0, w, h)
    const axes = grid && opts.scan ? ['Y', 'X', ds.paired ? 'R' : 'Z'] : ['X', 'Y', 'Z']
    const signs = grid ? [1, -1, ds.paired ? -1 : 1] : [1, 1, 1]
    if (grid && opts.reverse) signs[opts.scan ? 0 : 1] *= -1
    if (grid && ds.paired && ds.presets) signs[opts.scan ? 1 : 0] *= -1
    for (const i of [0, 1, 2].sort((a, b) => signs[a] * m[6 + a] - signs[b] * m[6 + b])) {
      const x = m[i] * signs[i],
        y = -m[i + 3] * signs[i]
      if (x * x + y * y < 0.06) continue
      const color = axes[i] === 'X' ? '#ff997d' : axes[i] === 'Y' ? '#86e0b4' : '#86b9ff'
      ctx.lineWidth = 1.7
      ctx.strokeStyle = ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(mid, mid)
      ctx.lineTo(mid + x * 22, mid + y * 22)
      ctx.stroke()
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.font = 'bold 11px sans-serif'
      ctx.fillText(axes[i], mid + x * 32, mid + y * 32)
    }
  }
  zoom(factor: number, p?: XY) {
    this.camera?.zoomAt(factor, this.surface.clientWidth, this.surface.clientHeight, p)
    this.refresh()
  }
  fit() {
    this.camera?.fit()
    this.refresh()
  }
  rotate(dx: number, dy: number) {
    this.camera?.rotate(dx * 0.08, dy * 0.08)
    this.refresh()
  }
  save() {
    if (this.loaded && this.cloud && this.colors)
      download(plyBlob(this.cloud, this.colors, this.ws), this.ws.baseName + '-points.ply')
  }
}

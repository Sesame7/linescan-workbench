import { Camera, paintCloud, positions, type Preset } from './camera.ts'
import { renderer } from './renderer.ts'
import { gesture, clientPoint, type XY } from './view.ts'
import type { Workspace } from './workspace.ts'
import { clamp, message, recordAt, version, type Cloud } from './model.ts'
import { $, btn, all, canvas, fmt, comma, pressed, download, setupCanvas, toast } from './ui.ts'
import { busy, readout, viewError, pair } from './grid.ts'
import { aborted } from './client.ts'
import { colorPreview, stages, type Preview } from './process-view.ts'
import { processedPLY } from './process-output.ts'

export function plyBlob(cloud: Cloud, colors: Uint8Array, ws?: Pick<Workspace, 'ds' | 'settings'>) {
  const { xyz, origin } = cloud,
    n = xyz.length / 3
  const source = origin && ws
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'comment LineScan Workbench - visible selection, coordinates in source units',
    'comment workbench_version ' + version,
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
  private preview?: Preview
  private originalCamera?: Camera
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
    return this.preview?.cloud ?? this.cloud
  }
  get source() {
    return this.cloud
  }
  get scope() {
    return this.changed().area
  }
  get presentation() {
    return this.preview
  }
  get transformed() {
    return this.preview?.stage === 'level' || this.preview?.stage === 'parts'
  }
  get generating() {
    return !!this.loader
  }
  get nativeColors() {
    return (
      this.preview?.stage === 'rejects' ||
      (this.transformed
        ? this.preview?.stage === 'parts'
        : !!(this.cloud?.rgb || this.cloud?.texture) && this.rgb)
    )
  }
  get loaded() {
    return !!this.cloud && !!this.colors && !this.loader && this.positionKey === this.changed().key
  }
  private changed() {
    const { grid, settings } = this.ws
    const area = this.ws.cloudArea ?? grid?.view.area ?? { top: 0, bottom: 0, left: 0, right: 0 }
    const { pitch, step, floor, ceiling, missing, offset, scan, reverse } = settings
    const key = JSON.stringify({ area, pitch, step, floor, ceiling, missing, offset, scan, reverse })
    return { area, key }
  }
  async show() {
    window.clearTimeout(this.recalcTimer)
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
    this.ws.process.loading()
    this.preview = undefined
    this.originalCamera = undefined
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
        this.ws.process.ready()
      }
    }
  }
  present(view?: Preview) {
    if (!this.active || !this.cloud || !this.camera || !this.colors) return
    if (this.preview !== view) {
      if (!this.preview) this.originalCamera = this.camera
      if (view) {
        const cam = new Camera(view.geometry.vertices)
        cam.matchAngle(this.camera)
        this.camera = cam
      } else if (this.originalCamera) {
        this.camera = this.originalCamera
        this.originalCamera = undefined
      }
      this.lastPose = undefined
      this.preview = view
      readout([])
    }
    if (!this.ws.process.selected) this.camera.pivot = undefined
    this.upload()
  }
  /** Keep the current view when possible. Bring tiny or offscreen selections into context. */
  focusPart(id: number) {
    const view = this.preview,
      cam = this.camera
    if (!view || view.stage !== 'parts' || view.isolated || !cam || !id) return
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight
    if (!w || !h) return
    const pose = cam.pose(w, h)
    let left = Infinity,
      right = -Infinity,
      top = Infinity,
      bottom = -Infinity
    for (let i = 0; i < view.ids.length; i++) {
      if (view.result.labels[view.ids[i]] !== id) continue
      const p = cam.project(i, pose)
      left = Math.min(left, p.x)
      right = Math.max(right, p.x)
      top = Math.min(top, p.y)
      bottom = Math.max(bottom, p.y)
    }
    if (!Number.isFinite(left)) return
    const extent = Math.max((right - left) / w, (bottom - top) / h)
    const part = view.result.parts[id - 1]
    cam.pivot = view.geometry.point(part.cx, part.cy, (part.low + part.high) / 2)
    if (extent > 0.14 && left >= 8 && right <= w - 8 && top >= 8 && bottom <= h - 8) return
    const x = (left + right) / 2,
      y = (top + bottom) / 2
    cam.zoomAt(0.52 / Math.max(0.002, extent), w, h, { x, y })
    cam.pan(w / 2 - x, h / 2 - y, w, h)
    this.refresh()
  }
  recolor() {
    if (!this.cloud || !this.camera) return
    this.colors = paintCloud(this.cloud, this.ws.settings, this.rgb)
    this.upload()
  }
  private upload() {
    if (!this.cloud || !this.camera || !this.colors) return
    const view = this.preview
    if (view) colorPreview(view, this.cloud, this.colors, this.ws.settings, this.ws.process.selected)
    this.renderer!.update(this.camera.vertices, view?.colors ?? this.colors)
    this.camera.size = this.size
    this.ws.legend()
    $('zoomBar').hidden = false
    $('cloudStats').hidden = false
    const missing = this.rgb && !view ? this.cloud.texture?.unmatched : 0
    $('cloudStats').textContent =
      (this.ws.cloudArea ? '选区 · ' : '') +
      (view ? (view.stage === 'rejects' ? '红色为剔除点' : stages[view.stage]) + ' · ' : '') +
      (this.cloud.step > 1 ? '抽样 ' : '') +
      comma(this.range!.sampled) +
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
        if (pan) this.camera.pan(dx, dy, c.clientWidth, c.clientHeight)
        else this.camera.rotate(dx * 0.006, -dy * 0.006)
        this.refresh()
      },
      wheel: (d, p) => this.zoom(Math.exp(-clamp(d, -420, 420) * 0.0017), p),
      pinch: (ratio, p, delta) => {
        if (!this.camera) return
        this.camera.pan(delta.x, delta.y, c.clientWidth, c.clientHeight)
        this.zoom(ratio, p)
      },
      hover: p => this.requestPick(p),
      finish: (p, moved, e) => {
        if (
          !moved &&
          e.button === 0 &&
          !pan &&
          (this.ws.ruler.active || this.ws.process.active) &&
          this.loaded &&
          this.camera &&
          this.lastPose &&
          this.cloud
        ) {
          const k = this.camera.pick(p, this.lastPose)
          if (!this.ws.ruler.active) this.ws.process.pick(k)
          else if (k >= 0) this.ws.ruler.pickCloud(k, this.range!)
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
        if (!this.camera || !this.lastPose || this.ws.ruler.active || this.ws.process.picking) return
        const k = this.camera.pick(clientPoint(e, c), this.lastPose)
        const origin = this.range?.origin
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
      const { xyz, origin } = this.range!
      const leveled = this.transformed && !!this.preview?.result.datum
      const label = this.preview?.result.labels[this.preview.ids[k]]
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
        label === -1 ? '<em>剔除点</em>' : label ? pair('区域', label) : undefined,
        src && ds.frames > 1 ? pair(ds.paired ? 'R 帧' : '帧', src.frame) : undefined,
        src ? pair('行', src.row) : undefined,
        col != null ? pair('列', col) : undefined,
        pair(leveled ? 'U' : 'X', fmt(xyz[3 * k], 4)),
        pair(leveled ? 'V' : 'Y', fmt(xyz[3 * k + 1], 4)),
        pair(leveled ? 'H' : ds.paired ? 'R' : 'Z', fmt(xyz[3 * k + 2], 4)),
      ])
    })
  }
  drawMeasures() {
    const surface = canvas('sceneMeasure')
    const camera = this.camera,
      pose = this.lastPose
    surface.hidden =
      !(this.ws.ruler.active || this.ws.process.hasOverlay) || !this.active || !camera || !pose
    if (surface.hidden || !camera || !pose) return
    const { ctx, w, h } = setupCanvas(surface)
    ctx.clearRect(0, 0, w, h)
    if (this.ws.ruler.active) this.ws.ruler.paintCloud(ctx, i => camera.project(i, pose))
    else this.ws.process.draw(ctx, camera, pose)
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
    const leveled = this.transformed && this.preview?.result.datum
    const axes = leveled
      ? grid && opts.scan
        ? ['V', 'U', 'H']
        : ['U', 'V', 'H']
      : grid && opts.scan
        ? ['Y', 'X', ds.paired ? 'R' : 'Z']
        : ['X', 'Y', 'Z']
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
    if (this.loaded && this.preview && this.cloud) {
      const v = this.preview
      const name = v.isolated ? 'region-' + v.isolated : v.stage
      download(
        processedPLY(v, {
          ds: this.ws.ds,
          settings: this.ws.settings,
          source: this.cloud,
          area: this.scope,
        }),
        this.ws.baseName + '-' + name + '.ply',
      )
      return
    }
    if (this.loaded && this.cloud && this.colors)
      download(plyBlob(this.cloud, this.colors, this.ws), this.ws.baseName + '-points.ply')
  }
}

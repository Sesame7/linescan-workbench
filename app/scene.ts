import { Camera, paintCloud, layout, type Preset } from './camera.ts'
import { drawSection3D } from './section-path.ts'
import { pinDots } from './tiles.ts'
import { renderer } from './renderer.ts'
import { orbit } from './orbit.ts'
import { clientPoint, type XY } from './view.ts'
import type { Workspace } from './workspace.ts'
import {
  check,
  message,
  recordAt,
  inputPoint,
  rangeOK,
  type Cloud,
  type Probe,
  type PointReading,
} from './model.ts'
import type { SceneView } from './project.ts'
import type { RulerState } from './project-measure.ts'
import { $, btn, all, canvas, fmt, comma, pressed, download, setupCanvas, toast } from './ui.ts'
import { busy, readout, viewError, pair } from './grid.ts'
import { aborted } from './client.ts'
import { colorPreview, stages, type Preview } from './process-view.ts'
import { processedPLY } from './process-output.ts'
import { defaultMesh, gridLimit } from './mesh.ts'
import { areaSize } from './window.ts'
import { meshCapacity } from './cloud.ts'
import { onDrawer } from './shell.ts'
import { displayOptions } from './sidebar.ts'

import { plyBlob } from './ply-output.ts'
import { scanRecord } from './scan-vertices.ts'
export { plyBlob }
export class Scene {
  private ws: Workspace
  private surface: HTMLCanvasElement
  private renderer?: ReturnType<typeof renderer>
  private cloud?: Cloud
  private colors?: Uint8Array
  private camera?: Camera
  private project?: ReturnType<typeof layout>['point']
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
  private requestKey = ''
  private cursor?: Probe
  private lastPose?: ReturnType<Camera['pose']>
  notePoints?: number[]
  pinned?: PointReading
  private lookupId = 0
  async lookup(id: number, pick = false) {
    const { ws } = this
    const turn = ++this.lookupId
    try {
      const [point] = await ws.client.call('readings', { ids: [id] }, ws.signal)
      if (ws.signal.aborted || turn !== this.lookupId) return
      if (pick && (!this.loaded || !ws.ruler.active || this.preview)) return
      this.pin(point)
      if (pick && this.pinned === point) ws.ruler.pickReading(point)
    } catch (e) {
      if (!ws.signal.aborted && turn === this.lookupId) toast(message(e))
    }
  }
  pin(point: PointReading) {
    if (!rangeOK(point.xyz[2], this.ws.settings)) {
      toast('该点在当前高度筛选范围之外')
      return
    }
    if (this.preview) this.ws.process.close()
    this.notePoints = undefined
    this.pinned = point
    if (this.cloud?.mesh?.edits) this.raw()
    else if (this.loaded) this.centerPin()
  }
  unpin() {
    this.lookupId++
    if (!this.pinned) return
    this.pinned = undefined
    if (this.camera) this.camera.pivot = undefined
    readout([])
    this.drawMeasures()
  }
  private pinReadout() {
    const p = this.pinned
    readout(
      p
        ? [
            pair('点号', p.id),
            ...p.xyz.map((v, i) => pair('XYZ'[i], fmt(v, 6))),
            p.intensity !== undefined ? pair('强度', fmt(p.intensity, 5)) : undefined,
            p.acquisition ? pair('脉冲', p.acquisition.pulse!) : undefined,
          ]
        : [],
    )
  }
  private hitPin(at: XY) {
    if (!this.pinned || this.preview || !this.camera || !this.project || !this.lastPose) return
    const p = this.camera.projectPoint(this.project(...this.pinned.xyz), this.lastPose)
    if (Math.hypot(p.x - at.x, p.y - at.y) <= 10) return this.pinned
  }
  private centerPin() {
    const cam = this.camera,
      p = this.pinned
    if (!cam || !p || !this.project || this.preview) return
    if (!rangeOK(p.xyz[2], this.ws.settings)) {
      this.unpin()
      return
    }
    const w = this.surface.clientWidth,
      h = this.surface.clientHeight
    const at = this.project(...p.xyz)
    const here = cam.projectPoint(at, cam.pose(w, h))
    if (!Number.isFinite(here.x + here.y)) {
      this.unpin()
      toast('坐标跨度超出显示范围')
      return
    }
    cam.pivot = at
    cam.pan(w / 2 - here.x, h / 2 - here.y, w, h)
    this.pinReadout()
    this.refresh()
  }
  color: 'height' | 'intensity' | 'rgb'
  get rgb() {
    return this.color === 'rgb'
  }
  get intensity() {
    return this.color === 'intensity'
  }
  continuePage(previous: Scene) {
    const from = previous.ws.settings,
      to = this.ws.settings
    this.size = previous.size
    to.palette = from.palette
    to.shade = from.shade
    this.color =
      previous.rgb && this.ws.ds.hasColors
        ? 'rgb'
        : previous.intensity && to.intensity
          ? 'intensity'
          : 'height'
    if (from.intensity && to.intensity) {
      const { low, high, gamma } = from.intensity
      Object.assign(to.intensity, { low, high, gamma })
    }
  }
  mesh = false
  recipe = defaultMesh()
  private recovered?: { state: SceneView; ruler?: RulerState }
  snapshot(): SceneView {
    const camera = this.originalCamera ?? this.camera
    check(this.loaded && camera, '请等待三维数据加载完成')
    return {
      area: this.ws.grid ? this.scope : undefined,
      joint: !!this.ws.grid?.joint,
      rgb: this.rgb,
      ...(this.intensity && { intensity: true }),
      mesh: this.mesh,
      recipe: this.recipe,
      size: this.size,
      camera: camera.snapshot(),
    }
  }
  prepare(state: SceneView, ruler?: RulerState) {
    this.color = state.intensity ? 'intensity' : state.rgb ? 'rgb' : 'height'
    this.mesh = state.mesh
    this.recipe = state.recipe
    this.size = state.size
    this.recovered = { state, ruler }
  }
  get canMesh() {
    return this.ws.grid ? !!this.ws.settings.height : !!this.ws.ds.faces
  }
  get canSwitch() {
    return this.canMesh && !this.ws.process.active && !this.ws.ruler.active && !this.ws.slice?.active
  }
  selectMesh(value: boolean) {
    if (value && (!this.canSwitch || !this.active)) return
    if (value && this.ws.grid && areaSize(this.scope) > gridLimit) {
      toast('范围超过 420 万像素，请在二维视图框选后按 G')
      return
    }
    this.mesh = value
    if (this.active) void this.show()
  }
  raw() {
    if (this.mesh) this.selectMesh(false)
  }
  size = 1
  constructor(ws: Workspace) {
    this.ws = ws
    this.color = ws.ds.hasColors ? 'rgb' : 'height'
    this.mesh = !!ws.ds.faces && (ws.ds.totalPoints ?? 0) <= meshCapacity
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
  get turn() {
    return this.camera?.turn ?? 0
  }
  orient(turn: number) {
    this.camera?.orient(turn)
    this.originalCamera?.orient(turn)
    this.refresh()
  }
  settle() {
    this.renderer?.settle?.()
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
    const key = JSON.stringify({
      area,
      pitch,
      step,
      floor,
      ceiling,
      missing,
      offset,
      scan,
      reverse,
      mesh: this.mesh ? this.recipe : null,
    })
    return { area, key }
  }
  async show() {
    window.clearTimeout(this.recalcTimer)
    this.active = true
    const ws = this.ws
    const mesh = this.mesh
    const label = mesh ? '生成三角网' : '生成点云'
    const previous = this.camera
    const { area, key } = this.changed()
    this.requestKey = key
    if (this.cloud && this.positionKey === key) {
      this.recolor()
      return
    }
    this.loader?.abort()
    const token = new AbortController()
    this.loader = token
    this.ws.process.loading()
    if (!this.ws.grid?.joint || !this.cursor) readout([])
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
    busy(label)
    try {
      const cloud = await ws.client.call(
        'cloud',
        { area, settings: ws.settings, mesh: mesh ? this.recipe : undefined },
        token.signal,
        (n, total) => busy(label + ' · ' + Math.floor((n * 100) / total) + '%'),
      )
      if (token.signal.aborted) return
      this.renderer ??= renderer(this.surface)
      this.cloud = cloud
      this.positionKey = key
      const geometry = layout(cloud, ws.ds, ws.settings)
      this.project = geometry.point
      this.camera = new Camera(geometry.vertices, cloud.mesh?.faces)
      const resume = this.recovered
      this.recovered = undefined
      if (resume) this.camera.restore(resume.state.camera)
      else if (previous) this.camera.matchAngle(previous)
      else if (ws.ds.kind === 'points')
        this.camera.fitLongAxis(this.surface.clientWidth, this.surface.clientHeight)
      this.surface.style.visibility = 'visible'
      $('triad').hidden = false
      this.recolor()
      if (resume?.ruler?.domain === 'cloud' && !ws.ruler.active) {
        const ids = resume.ruler.pins.filter(p => p.index === undefined).map(p => p.source!)
        let direct: PointReading[] = []
        if (ids.length) {
          try {
            direct = await ws.client.call('readings', { ids }, token.signal)
          } catch {
            // Missing source records invalidate the whole measurement, never a subset.
          }
          if (token.signal.aborted) return
        }
        if (!ws.ruler.active) ws.ruler.restore(resume.ruler, undefined, direct)
      }
      if (this.pinned) this.centerPin()
    } catch (err) {
      if (!aborted(err) && !token.signal.aborted) {
        if (mesh) {
          this.ws.slice?.close()
          this.mesh = false
          toast(message(err))
          if (onDrawer(btn('display'))) displayOptions(ws, true)
          await this.show()
        } else viewError(message(err))
      }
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
    if (view) this.unpin()
    if (!this.ws.process.selected && !this.pinned) this.camera.pivot = undefined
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
    this.colors = paintCloud(
      this.cloud,
      this.ws.settings,
      this.rgb,
      this.intensity ? this.ws.settings.intensity : undefined,
    )
    const edits = this.cloud.mesh?.edits
    if (edits?.filled) {
      if (this.colors === this.cloud.rgb) this.colors = this.colors.slice()
      for (let i = 0; i < edits.codes.length; i++)
        if (edits.codes[i] === 2) this.colors.set([255, 98, 154], 3 * i)
    }
    this.upload()
  }
  private upload() {
    if (!this.cloud || !this.camera || !this.colors) return
    const view = this.preview
    if (view) colorPreview(view, this.cloud, this.colors, this.ws.settings, this.ws.process.selected)
    this.renderer!.update(
      this.camera.vertices,
      view?.colors ?? this.colors,
      view ? undefined : this.cloud.mesh?.faces,
    )
    this.camera.size = this.size
    this.ws.legend()
    $('zoomBar').hidden = false
    $('cloudStats').hidden = false
    const missing = this.rgb && !view ? this.cloud.texture?.unmatched : 0
    const mesh = this.cloud.mesh
    const edits = mesh?.edits
    const stats = $('cloudStats')
    stats.textContent =
      (this.ws.cloudArea ? '选区 · ' : '') +
      (view ? (view.stage === 'rejects' ? '红色为剔除点' : stages[view.stage]) + ' · ' : '') +
      (this.cloud.step > 1 ? '抽样 ' : '') +
      (mesh
        ? comma(mesh.faces.length / 3) +
          ' 面' +
          (edits?.smoothed ? ' · 平滑' : '') +
          (edits?.filled ? ' · 补点 ' + comma(edits.filled) : '')
        : comma(this.range!.sampled) + ' 点') +
      (missing ? ' · ' + comma(missing) + ' 无图像' : '')
    this.updateToggle()
    if (mesh?.recipe && $('meshJump'))
      $<HTMLInputElement>('meshJump').placeholder = '自动 ' + fmt(mesh.recipe.usedJump, 5)
    this.refresh()
  }
  updateToggle() {
    const stats = btn('cloudStats')
    stats.disabled = !this.canSwitch
    stats.title = !this.canSwitch ? '' : this.mesh ? '显示原始点云 (G)' : '显示三角网 (G)'
  }
  follow() {
    if (!this.active) return
    window.clearTimeout(this.recalcTimer)
    if (this.changed().key !== this.requestKey)
      this.recalcTimer = window.setTimeout(() => void this.show(), 135)
  }
  indicate(p?: Probe) {
    this.cursor = p
    this.drawMeasures()
  }
  private pointMarker(at?: { line: number; col: number }) {
    const g = this.ws.grid
    if (!g?.joint) return
    g.overlays.marker = at
    g.refresh()
  }
  update() {
    if (!this.active) return
    window.clearTimeout(this.recalcTimer)
    if (this.cloud && this.positionKey === this.changed().key) this.recolor()
    else this.recalcTimer = window.setTimeout(() => void this.show(), 85)
  }
  hide() {
    this.recovered = undefined
    this.active = false
    this.cursor = undefined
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
    $('cloudStats').addEventListener(
      'click',
      () => {
        if (!this.canSwitch) return
        this.selectMesh(!this.mesh)
        if (onDrawer(btn('display'))) displayOptions(this.ws, true)
      },
      { signal },
    )
    orbit(
      c,
      signal,
      () => this.camera,
      () => this.refresh(),
      {
        start: () => this.pinReadout(),
        hover: p => this.requestPick(p),
        finish: (p, click, moved) => {
          if (
            click &&
            (this.ws.ruler.active ||
              this.ws.process.active ||
              this.ws.measure?.tool === 'section' ||
              this.ws.slice?.active) &&
            this.loaded &&
            this.camera &&
            this.lastPose &&
            this.cloud
          ) {
            const pin = this.ws.ruler.active && this.hitPin(p)
            const k = pin ? -1 : this.camera.pick(p, this.lastPose)
            if (pin) this.ws.ruler.pickReading(pin)
            else if (this.ws.slice?.active) this.ws.slice.pick(k)
            else if (this.ws.measure?.tool === 'section' && this.cloud.origin && k >= 0) {
              this.ws.measure.path.pick({
                line: this.cloud.origin[k * 2 + 1],
                col: this.cloud.origin[k * 2],
              })
            } else if (!this.ws.ruler.active && this.ws.process.active) this.ws.process.pick(k)
            else if (k >= 0 && this.ws.ruler.active) this.ws.ruler.pickCloud(k, this.range!)
            else toast('未选中点云中的点')
          }
          if (!moved) this.requestPick(p)
        },
        leave: () => {
          cancelAnimationFrame(this.pickId)
          this.pickId = 0
          this.ws.measure?.track()
          this.pointMarker()
          this.pinReadout()
        },
      },
    )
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
      if (this.hitPin(p)) return this.pinReadout()
      const k = this.camera.pick(p, this.lastPose)
      if (k < 0) {
        this.pointMarker()
        this.ws.measure?.track()
        this.pinReadout()
        return
      }
      const { xyz, origin } = this.range!
      const edits = this.range!.mesh?.edits
      const leveled = this.transformed && !!this.preview?.result.datum
      const label = this.preview?.result.labels[this.preview.ids[k]]
      const line = origin?.[k * 2 + 1],
        col = origin?.[k * 2]
      const ds = this.ws.ds
      const src = line != null ? recordAt(ds, line, this.ws.settings.offset) : undefined
      const trace = this.cloud.trace
      const i = this.preview?.ids[k] ?? k
      const originalLine = trace?.pixels[2 * i + 1]
      const loc = trace && originalLine !== undefined ? scanRecord(trace.basis, originalLine) : undefined
      if (line != null && col != null) {
        this.ws.measure?.track({ line, col })
        this.pointMarker({ line, col })
      }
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
        ds.kind === 'points' && !trace ? pair('点号', inputPoint(this.cloud, i)) : undefined,
        this.cloud.intensity ? pair('强度', fmt(this.cloud.intensity[i], 5)) : undefined,
        edits?.codes[k] === 2
          ? '<em>插补点</em>'
          : edits?.codes[k] === 1
            ? pair('原值', fmt(edits.raw[k], 4))
            : undefined,
        label === -1 ? '<em>剔除点</em>' : label ? pair('区域', label) : undefined,
        trace && loc ? pair('源行', originalLine!) : undefined,
        trace && loc ? pair('列', trace.pixels[2 * i]) : undefined,
        trace && loc ? pair('高度帧', loc.frame + ' · ' + loc.row) : undefined,
        trace && loc ? pair('脉冲', trace.pulses[i]) : undefined,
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
    const section = !this.ws.process.active ? this.ws.measure?.sectionData : undefined
    surface.hidden =
      !(
        this.ws.ruler.active ||
        this.ws.process.hasOverlay ||
        section ||
        this.ws.slice?.active ||
        this.pinned ||
        this.notePoints?.length ||
        this.cursor?.valid
      ) ||
      !this.active ||
      !camera ||
      !pose
    if (surface.hidden || !camera || !pose) return
    const { ctx, w, h } = setupCanvas(surface)
    ctx.clearRect(0, 0, w, h)
    if (this.ws.ruler.active)
      this.ws.ruler.paintCloud(ctx, ({ index, raw }) =>
        index === undefined
          ? camera.projectPoint(this.project!(raw.x, raw.y, raw.z), pose)
          : camera.project(index, pose),
      )
    else if (this.ws.slice?.active && this.project) this.ws.slice.draw(ctx, this.project, camera, pose)
    else if (section && this.project) drawSection3D(ctx, this.ws, section, this.project, camera, pose)
    else this.ws.process.draw(ctx, camera, pose)
    if (this.pinned && !this.preview && this.project) {
      const q = camera.projectPoint(this.project(...this.pinned.xyz), pose)
      ctx.save()
      ctx.beginPath()
      ctx.arc(q.x, q.y, 10, 0, 2 * Math.PI)
      ctx.lineWidth = 4
      ctx.strokeStyle = '#132d33'
      ctx.stroke()
      ctx.lineWidth = 1.8
      ctx.strokeStyle = '#fff'
      ctx.stroke()
      pinDots(ctx, [q])
      ctx.restore()
    }
    if (this.notePoints?.length && !this.preview && this.project) {
      const points = []
      const xyz = this.notePoints
      for (let i = 0; i < xyz.length; i += 3)
        points.push(camera.projectPoint(this.project(xyz[i], xyz[i + 1], xyz[i + 2]), pose))
      pinDots(ctx, points)
    }
    const p = this.cursor
    if (this.ws.grid?.joint && p?.valid && p.value !== undefined && this.project) {
      const q = camera.projectPoint(
        this.project(
          p.x ?? p.col * this.ws.settings.step,
          p.y ?? p.line * this.ws.settings.pitch,
          p.value,
        ),
        pose,
      )
      ctx.beginPath()
      ctx.arc(q.x, q.y, 5.5, 0, 2 * Math.PI)
      ctx.fillStyle = '#ffb347'
      ctx.fill()
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 2
      ctx.stroke()
    }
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
      const shaded =
        this.ws.settings.shade &&
        !this.nativeColors &&
        !this.preview &&
        (this.ws.ds.kind === 'points' || this.mesh)
      this.renderer.draw(pose, shaded)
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
    if (grid && ds.paired && (ds.presets || ds.cut?.flippedX)) signs[opts.scan ? 1 : 0] *= -1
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
    this.unpin()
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
      download(
        plyBlob(this.cloud, this.colors, this.ws),
        this.ws.baseName + (this.cloud.mesh ? '-mesh.ply' : '-points.ply'),
      )
  }
}

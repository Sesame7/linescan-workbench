import type { Client } from './client.ts'
import type { Bounds, Dataset, Index, Methods, Options, Probe, View } from './model.ts'
import { clamp, recordAt } from './model.ts'
import { GridView, busy, viewError, readout, sizeText } from './grid.ts'
import { $, all, btn, q, pressed, fmt, input, icon, toast } from './ui.ts'
import { palettes } from './palette.ts'
import { closeMenu, onDrawer } from './shell.ts'
import { dataInfo, displayOptions } from './sidebar.ts'
import { Scene } from './scene.ts'
import { Measure } from './measure.ts'
import { Review } from './review.ts'
import { Ruler } from './ruler.ts'
import { canSimulate } from './scenario.ts'
import { Processing } from './processing-ui.ts'
import { SeriesPanel } from './series-ui.ts'
import { SurfacePanel } from './surface-ui.ts'
import { SyncPanel } from './sync-ui.ts'
import { snapshot } from './capture.ts'
import { canBeCloud } from './point-pair.ts'
import { registrationDialog } from './registration-ui.ts'
import { SliceView } from './slice-view.ts'
import { laserPossible } from './laser.ts'
import { pcdUnit } from './pcd-output.ts'

export class Workspace {
  openDerived?: (file: File, preferred?: string) => void
  inspectSource?: (a: import('./provenance.ts').Acquisition) => void
  ds: Dataset
  index: Index
  client: Client
  args: Methods['open']['args']
  choose: (options: Methods['open']['args']) => void
  grid?: GridView
  scene?: Scene
  measure?: Measure
  slice?: SliceView
  review: Review
  ruler: Ruler
  process: Processing
  series: SeriesPanel
  surface: SurfacePanel
  sync: SyncPanel
  batchRegistration?: import('./plan.ts').Plan
  cloudArea?: Bounds
  settings: Options
  mode: View
  latest?: Probe
  private controller = new AbortController()
  private faults = new Set<string>()
  get signal() {
    return this.controller.signal
  }
  get baseName() {
    return this.ds.name.replace(/\.\w+$/, '')
  }
  constructor(
    client: Client,
    index: Index,
    ds: Dataset,
    args: Methods['open']['args'],
    choose: Workspace['choose'],
    project?: import('./project.ts').Project,
  ) {
    this.ds = ds
    this.index = index
    this.client = client
    this.args = args
    this.choose = choose
    this.settings = structuredClone(project?.settings ?? ds.defaults)
    this.mode =
      ds.kind === 'points'
        ? 'cloud'
        : ds.defaults.image
          ? ds.defaults.height
            ? 'compare'
            : 'image'
          : 'height'
    $('graph').hidden = true
    $('stage').classList.remove('linked')
    $('frameButton').hidden = true
    $('panels').hidden = true
    $('scene').hidden = true
    $('plotError').hidden = true
    $('overview').hidden = true
    $('togglePlot').hidden = true
    $('analyze').hidden = true
    $('passDiff').hidden = true
    $('cloudDiff').hidden =
      ds.kind !== 'points' || !index.groups.some(g => g.id !== ds.id && canBeCloud(g))
    $('dimensions').textContent = sizeText(ds)
    $('dimensions').hidden = ds.kind === 'points'
    btn('frameButton').title = ds.kind === 'points' ? '按点号定位 (J)' : '定位原始帧 (J)'
    btn('frameButton').classList.toggle('pointJump', ds.kind === 'points')
    $('panels').classList.remove('selecting')
    readout([])
    busy()
    viewError()
    this.buildModes()
    this.bind()
    if (ds.kind !== 'points') {
      this.grid = new GridView(client, ds, this.settings, {
        leave: () => {
          this.measure?.track()
          if (this.grid?.joint) this.scene?.indicate()
        },
        probe: p => {
          this.latest = p
          this.measure?.track(p)
          if (this.grid?.joint) this.scene?.indicate(p)
        },
        path: (a, b, preview) => this.measure?.path.draw(a, b, preview),
        section: line => this.measure?.section(line),
        pick: (at, channel) => this.ruler.pickGrid(at, channel),
        drawing: () => this.ruler.clear(),
        region: box =>
          this.sync.active
            ? this.sync.box(box)
            : this.surface.active
              ? this.surface.box(box)
              : this.ruler.active
                ? this.ruler.box(box)
                : this.measure?.box(box),
        moved: () => {
          if (this.grid?.joint) this.scene?.follow()
        },
        fault: s => {
          this.faults.add(s)
          this.updateIssues()
        },
      })
      this.measure = new Measure(this)
    }
    this.review = new Review(this)
    this.ruler = new Ruler(this)
    this.process = new Processing(this)
    this.series = new SeriesPanel(this)
    this.surface = new SurfacePanel(this)
    this.sync = new SyncPanel(this)
    if (ds.kind === 'points') this.slice = new SliceView(this)
    if (project) {
      this.mode = project.mode
      this.ruler.setScale(project.scale)
      if (project.standards) Object.assign(this.ruler.standards, project.standards)
      if (project.scene) {
        this.scene = new Scene(this)
        this.scene.prepare(project.scene, project.ruler)
        if (!project.scene.joint) this.cloudArea = project.scene.area
      }
    }
    this.setMode(this.mode, true, project?.scene?.mesh, project?.scene?.joint)
    if (ds.gauge && !project) this.process.open()
    this.updateIssues()
  }
  destroy() {
    this.controller.abort()
    this.grid?.destroy()
    this.scene?.destroy()
  }
  get problems() {
    return [...this.ds.issues, ...this.index.notes, ...this.faults]
  }
  private updateIssues() {
    const issues = this.problems
    if (this.ds.cropped) issues.unshift('仅车体')
    const visible = issues.filter(x => !x.startsWith('灰度按') && !x.startsWith('仅显示顶点'))
    const el = $('issues')
    el.hidden = !visible.length
    el.textContent =
      visible.length === 1 ? visible[0].split(/[，·]/)[0].slice(0, 18) : visible.length + ' 项需留意'
    el.title = issues.join('\n')
  }
  private buildModes() {
    const { defaults, kind } = this.ds
    const modes: [View, string][] = []
    if (defaults.image) modes.push(['image', defaults.image.rgb ? '图像' : '灰度'])
    if (defaults.height && kind !== 'profile') {
      modes.push(['height', '高度'])
      if (defaults.image) modes.push(['compare', this.ds.other ? '双通道' : '对照'])
    }
    if (this.ds.other) modes.push(['passes', '两次过车'])
    if (defaults.height && kind !== 'profile') modes.push(['cloud', '点云'])
    $('modes').innerHTML =
      modes.length < 2
        ? ''
        : modes.map(([mode, label]) => `<button data-view="${mode}">${label}</button>`).join('')
    document.body.classList.toggle('has-modes', modes.length > 1)
    for (const el of all('[data-view]')) el.onclick = () => this.setMode(el.dataset.view as View)
  }
  get linkable() {
    return !!this.grid && !!this.settings.height && this.ds.kind !== 'profile' && this.mode !== 'passes'
  }
  toggleLink() {
    if (!this.linkable) return
    const grid = this.grid!,
      measure = this.measure!
    if (grid.joint) {
      this.unlink()
      return
    }
    const target = grid.overlays.cursor
    const area = this.cloudArea ?? (measure.tool === 'region' ? grid.overlays.box : undefined)
    this.ruler.close()
    this.process.close()
    if (measure.tool !== 'section') measure.show('section')
    this.cloudArea = undefined
    this.setMode('cloud', false, this.mode === 'cloud' && !!this.scene?.mesh, true)
    const view = grid.view
    if (area) {
      view.frameArea(area, 0.9, 0)
      if (!measure.path.segment) grid.select(Math.floor((area.top + area.bottom) / 2))
    } else if (!measure.path.segment) {
      const line = target?.line ?? grid.overlays.line ?? Math.floor(view.line)
      const col = target?.col ?? Math.floor(view.col)
      if ((view.along * view.across) / view.scale ** 2 > 4_200_000) {
        view.zoomTo(Math.sqrt((view.along * view.across) / 850000))
        view.line = line + 0.5
        view.col = col + 0.5
        view.constrain()
      }
      grid.select(line)
    }
    grid.refresh()
    void this.scene!.show()
  }
  unlink() {
    if (!this.grid?.joint) return
    this.grid.joint = false
    this.grid.hide()
    $('stage').classList.remove('linked')
    $('frameButton').hidden = true
    if ($('link3d')) pressed(btn('link3d'), false)
  }
  setMode(mode: View, initial = false, mesh = false, linked = false) {
    if (!initial && mode === this.mode && !linked && !this.grid?.joint) return
    this.unlink()
    this.series.close()
    this.surface.close()
    this.sync.close()
    this.process.clearTrace()
    if (mode !== 'cloud') {
      this.process.close()
      this.cloudArea = undefined
    }
    this.mode = mode
    $('passDiff').hidden = mode !== 'passes'
    for (const el of all('[data-view]')) pressed(el, el.dataset.view === mode)
    const cloud = mode === 'cloud'
    $('process').hidden = !cloud
    for (const el of all('[data-camera]')) el.hidden = !cloud
    btn('actual').title = cloud ? '还原比例 (1)' : '原始像素 (1)'
    $('zoomBar').hidden = false
    const jump = btn('frameButton')
    jump.hidden = this.ds.kind !== 'points'
    if (!jump.hidden) jump.innerHTML = icon('locate') + '<span>' + sizeText(this.ds) + '  ⌄</span>'
    $('scene').hidden = !cloud
    const profile = this.ds.kind === 'profile'
    $('stage').hidden = profile
    readout([])
    viewError()
    busy()
    if (profile) {
      this.grid!.hide()
    } else if (mode !== 'cloud') {
      this.scene?.hide()
      this.grid!.show(mode, initial)
    } else {
      if (linked && this.grid) {
        this.grid.joint = true
        $('stage').classList.add('linked')
        this.grid.show(this.ds.defaults.image ? 'image' : 'height')
      } else this.grid?.hide()
      this.scene ??= new Scene(this)
      if (this.grid) this.scene.mesh = mesh
      if (!linked) void this.scene.show()
    }
    this.measure?.mode()
    this.review.mode()
    this.ruler.mode()
    this.legend()
    if (onDrawer(btn('display'))) displayOptions(this, true)
  }
  legend() {
    const converted = this.mode === 'cloud' && this.scene?.transformed
    const scale = this.ruler?.scaleValues ?? {}
    const laser = !!this.ds.cut?.laser && !converted
    const intensity =
      this.mode === 'cloud' && !converted && this.scene?.intensity ? this.settings.intensity : undefined
    const st = intensity ?? (converted ? this.scene?.range : (this.settings.height ?? this.scene?.range))
    const el = $('legend')
    const owner = this.mode === 'compare' ? $('panelB') : $('stage')
    if (el.parentElement !== owner) owner.append(el)
    el.hidden =
      this.mode === 'image' ||
      this.mode === 'passes' ||
      !st ||
      this.ds.kind === 'profile' ||
      !!(this.mode === 'cloud' && this.scene?.nativeColors)
    if (!el.hidden && st) {
      const spans = all('span', el)
      const factor = laser ? (scale.z ?? 1) : 1
      spans[0].textContent = (intensity ? 'I ' : '') + fmt(st.low * factor)
      spans[1].textContent =
        fmt(st.high * factor) +
        (intensity ? '' : laser ? (scale.z ? ' mm' : ' px') : this.ds.encoderScan ? ' mm' : '')
      q('b', el).style.background =
        'linear-gradient(to right,' +
        palettes[this.settings.palette].map(c => 'rgb(' + c.join(',') + ')').join(',') +
        ')'
    }
    const measured = this.ds.axis || this.ds.paired
    const across = measured ? scale.x : scale.column
    const calibrated = scale.z && scale.pitch && across
    const same = (a: number, b: number) => Math.abs(a - b) <= 1e-10 * Math.max(a, b)
    const proportional =
      calibrated &&
      same(scale.pitch!, this.settings.pitch * scale.z!) &&
      same(across!, (measured ? 1 : this.settings.step) * scale.z!)
    $('warning').textContent =
      this.mode === 'passes'
        ? '配准位置为估计值'
        : converted
          ? this.scene?.presentation?.result.axes.unit === '相对单位'
            ? '未完整标定 · 相对单位'
            : ''
          : this.mode === 'cloud' && this.grid && !proportional && !this.ds.coordinates
            ? calibrated
              ? '显示比例与标定不一致'
              : this.settings.pitch === this.ds.defaults.pitch
                ? '点云按估计行距显示'
                : '点云按自定行距显示'
            : ''
  }
  closeTools() {
    this.series.close()
    this.surface.close()
    this.sync.close()
    this.process.clearTrace()
    this.ruler.close()
    this.process.close()
    this.review.close()
    this.measure?.show('none')
  }
  apply(reset = true) {
    this.process.clearTrace()
    this.series.refresh()
    this.surface.refresh()
    this.sync.refresh()
    this.legend()
    this.grid?.changed(reset)
    this.scene?.update()
    this.slice?.refresh()
    this.measure?.refresh()
    this.review.refresh()
    this.ruler.refresh()
  }
  info(force = false) {
    dataInfo(this, force)
  }
  get extraction() {
    if (!this.grid || this.ds.pathScale) return
    const area =
      this.mode === 'cloud'
        ? this.cloudArea
        : this.measure?.tool === 'region'
          ? this.grid.overlays.box
          : undefined
    if (this.ds.kind === 'profile')
      return { label: '截面', box: { left: 0, right: this.ds.cols, top: 0, bottom: 1 } }
    return {
      label: area ? '选区' : this.mode === 'cloud' ? '点云范围' : '视区',
      box: area ?? this.grid.view.area,
    }
  }
  get hasCurrentPlan() {
    return this.surface.active
      ? (this.surface.subtool?.canSave ?? true)
      : !!(
          this.measure?.patternSpec ||
          this.ruler.flatness ||
          this.series.active ||
          this.sync.canSave ||
          this.process.canSavePlan ||
          this.review.active
        )
  }
  private toolMenu() {
    const group = $('contextTools')
    group.replaceChildren()
    const option = (symbol: string, label: string, key: string, run?: () => void) => {
      const button = document.createElement('button')
      button.innerHTML = icon(symbol) + label + (key ? '<kbd>' + key.toUpperCase() + '</kbd>' : '')
      button.onclick = () => {
        closeMenu()
        if (run) run()
        else this.key(key)
      }
      group.append(button)
    }
    if (this.sync.available && !this.sync.active) option('stream', '采集校对', 'c')
    if (this.series.available && !this.series.active) option('trend', '连续测量', 'b')
    if (this.surface.available && !this.surface.active && this.mode !== 'passes') {
      option('roi', '区域检测', 'd')
      if (laserPossible(this.ds) && !this.settings.height)
        option('wave', '激光线', '', () => this.surface.openLaser())
    }
    if (this.linkable) {
      option('layers', this.grid?.joint ? '关闭联动' : '三维联动', 'l')
      if (this.mode !== 'cloud') option('cloud', '点云处理', 't')
      if (this.mode !== 'cloud' || this.scene?.canSwitch)
        option('sample', this.mode === 'cloud' && this.scene?.mesh ? '返回点云' : '三角网', 'g')
    }
  }
  prepare(id: string) {
    if (id === 'toolMenu') this.toolMenu()
    else if (id === 'saveMenu') {
      const native = this.extraction
      const points =
        this.ds.kind === 'points' &&
        this.scene?.loaded &&
        (this.ds.derived || this.ds.faces || this.scene.range!.sampled !== this.ds.totalPoints)
      $('saveNative').hidden = !native && !points
      const pcd =
        native &&
        native.box.bottom - native.box.top > 1 &&
        pcdUnit(this.ds, this.settings, this.ruler.scaleValues)
      $('savePCD').hidden = !pcd
      if (pcd) {
        $('savePCD').innerHTML = icon('cloud') + '有序 PCD · ' + pcd
        $('savePCD').title =
          native!.label +
          ' ' +
          (native!.box.right - native!.box.left) +
          ' × ' +
          (native!.box.bottom - native!.box.top)
      }
      $('saveSimulation').hidden = !native || !canSimulate(this.ds) || this.mode === 'passes'
      if (points) {
        $('saveNative').innerHTML = icon('cloud') + '全部实测点 PLY'
        $('saveNative').title = '全部有限 XYZ 与源文件颜色'
      }
      if (native) {
        $('saveNative').innerHTML = icon('roi') + native.label + '原值 NPZ'
        const { left, right, top, bottom } = native.box
        $('saveNative').title = right - left + ' × ' + (bottom - top)
      }
      $('savePlan').hidden = !this.hasCurrentPlan
      $('saveCloud').hidden = this.mode !== 'cloud'
      $('saveCloud').innerHTML =
        icon('cloud') + (this.scene?.mesh ? '导出三角网 PLY' : '导出当前点云 PLY')
      btn('saveCloud').disabled = !this.scene?.loaded
      $('saveSection').hidden = !this.measure?.active && !this.slice?.active
      btn('saveSection').disabled = !this.measure?.ready && !this.slice?.ready
      $('saveSection').innerHTML =
        icon('wave') +
        (this.measure?.tool === 'region'
          ? '导出选区 CSV'
          : this.measure?.path.segment
            ? '导出剖线 CSV'
            : '导出截面 CSV')
    } else if (id === 'jump' && this.ds.kind === 'points' && this.scene) {
      const scene = this.scene,
        page = this.ds.pointPage
      const n = page?.total ?? this.ds.pointRecords ?? this.ds.totalPoints!
      const measure = this.ruler.active && scene.loaded && !scene.presentation
      $('locate').innerHTML =
        `<label class="pair">点号<input id="goPoint" type="number" inputmode="numeric" min="0" step="1" max="${n - 1}" value="${scene.pinned?.id ?? page?.first ?? 0}"></label>
       ${measure ? '<div class="pair"><button id="go">定位</button><button class="solid" id="takePoint">取点</button></div>' : '<button class="solid" id="go">定位</button>'}`
      const locate = (pick = false) => {
        const id = input('goPoint').valueAsNumber
        if (!Number.isSafeInteger(id) || id < 0 || id >= n) {
          toast('点号范围为 0 – ' + (n - 1))
          return
        }
        const outside = page && (id < page.first || id >= page.first + page.count)
        if (pick && outside) {
          toast('取点限当前分段')
          return
        }
        closeMenu()
        if (outside) {
          const target = this.index.groups.find(g => {
            const p = g.pointPage
            return p && p.file === page.file && id >= p.first && id < p.first + p.count
          })
          if (target) this.choose({ id: target.id, locatePoint: id })
          else toast('找不到对应的实测点')
          return
        }
        void scene.lookup(id, pick)
      }
      $('go').onclick = () => locate()
      if (measure) $('takePoint').onclick = () => locate(true)
      $('locate').onkeydown = e => {
        if (e.key === 'Enter' && e.target === input('goPoint')) locate(measure)
      }
    } else if (id === 'jump' && this.grid) {
      const grid = this.grid,
        ds = this.ds
      const lag = this.mode === 'height' ? this.settings.offset : 0
      const loc = recordAt(ds, Math.floor(grid.view.line), lag)
      const minFrame = recordAt(ds, 0, lag).frame,
        maxFrame = recordAt(ds, grid.view.lines - 1, lag).frame
      const rows = ds.streamLines ?? ds.rows
      const frameBox = ds.streamLines
        ? ''
        : `<label class="pair">${lag ? '高度帧' : '原始帧'}<input type="number" id="goFrame" min="${minFrame}" max="${maxFrame}" value="${loc.frame}"></label>`
      $('locate').innerHTML =
        frameBox +
        `<label class="pair">行<input type="number" id="goRow" min="0" max="${rows - 1}" value="${loc.row}"></label>
        <button class="solid" id="go">定位</button>`
      const locate = () => {
        const frame = ds.streamLines
          ? ds.first
          : clamp(Math.round(input('goFrame').valueAsNumber || 0), minFrame, maxFrame)
        const row = clamp(Math.round(input('goRow').valueAsNumber || 0), 0, rows - 1)
        const line = (frame - ds.first) * ds.rows + row - lag
        if (line < 0 || line >= grid.view.lines) {
          toast('所选行不在当前配对范围内')
          return
        }
        grid.go(line)
        closeMenu()
      }
      $('go').onclick = locate
      $('locate').onkeydown = e => {
        if (e.key === 'Enter') locate()
      }
    }
  }
  private bind() {
    const click = (id: string, f: () => void) =>
      $(id).addEventListener('click', f, { signal: this.signal })
    click('cloudDiff', () => registrationDialog(this))
    click('display', () => displayOptions(this))
    click('issues', () => this.info(true))
    click('zoomIn', () => this.zoom(1.35))
    click('zoomOut', () => this.zoom(1 / 1.35))
    click('actual', () =>
      this.mode === 'cloud' ? this.scene?.fit() : this.grid && this.zoom(1 / this.grid.view.scale),
    )
    click('fit', () => (this.mode === 'cloud' ? this.scene?.fit() : this.grid?.fit()))
    click('saveCloud', () => {
      closeMenu()
      this.scene?.save()
    })
    click('saveImage', () => {
      closeMenu()
      void snapshot(this).catch(e => toast(e.message))
    })
  }
  zoom(factor: number) {
    if (this.mode === 'cloud') this.scene?.zoom(factor)
    else this.grid?.zoom(factor)
  }
  key(key: string) {
    if (key === 'escape' && this.scene?.pinned) this.scene.unpin()
    else if (this.slice?.active && key === 'escape') this.slice.close()
    else if (this.series.active && key === 'escape') this.series.escape()
    else if (this.surface.active && key === 'escape') this.surface.escape()
    else if (this.sync.active && key === 'escape') this.sync.escape()
    else if (key === 'l' && this.linkable) this.toggleLink()
    else if (key === 'c' && this.sync.available) this.sync.active ? this.sync.close() : this.sync.open()
    else if (key === 'd' && !$('cloudDiff').hidden) $('cloudDiff').click()
    else if (key === 'd' && this.surface.available) this.surface.toggle()
    else if (key === 'b' && this.series.available) this.series.toggle()
    else if (key === 'g' && this.mode === 'cloud' && this.scene?.canSwitch) $('cloudStats').click()
    else if (
      key === 'g' &&
      this.settings.height &&
      this.ds.kind !== 'profile' &&
      this.mode !== 'passes' &&
      this.mode !== 'cloud'
    ) {
      this.cloudArea = this.measure?.tool === 'region' ? this.grid?.overlays.box : undefined
      this.setMode('cloud', false, true)
    } else if (this.process.tracing && (key === 'escape' || key === 't'))
      $(key === 't' ? 'traceReturn' : 'traceClose').click()
    else if (this.process.active && key === 'escape') this.process.escape()
    else if (this.process.picking && key === 'backspace') this.process.undo()
    else if (
      key === 't' &&
      (this.mode === 'cloud' ||
        (this.settings.height && this.ds.kind !== 'profile' && this.mode !== 'passes'))
    ) {
      if (this.mode === 'cloud') $('process').click()
      else this.process.open(this.measure?.tool === 'region' ? this.grid?.overlays.box : undefined)
    } else if (this.ruler.active && key === 'backspace') this.ruler.undo()
    else if (this.ruler.active && key === 'delete') this.ruler.clear()
    else if (key === 'escape' && this.ruler.active) this.ruler.close()
    else if (key === 'escape' && this.review.active) this.review.close()
    else if (key === 'escape' && this.measure?.active && !this.measure.single) this.measure.show('none')
    else if (['=', '+', '-'].includes(key)) this.zoom(key === '-' ? 1 / 1.3 : 1.3)
    else if (['f', '0', '1', 's', 'j', 'p', 'r', 'q', 'm'].includes(key)) {
      const id = (
        {
          f: 'fit',
          '0': 'fit',
          '1': 'actual',
          s: 'display',
          j: 'frameButton',
          p: 'togglePlot',
          r: 'analyze',
          q: 'quality',
          m: 'ruler',
        } as Record<string, string>
      )[key]
      if (!btn(id).hidden) btn(id).click()
    } else if (key.startsWith('arrow')) {
      const dx = Number(key === 'arrowleft') - Number(key === 'arrowright')
      const dy = Number(key === 'arrowup') - Number(key === 'arrowdown')
      if (this.mode === 'cloud') this.scene?.rotate(-dx, dy)
      else this.grid?.pan(dx * 70, dy * 70)
    } else return false
    return true
  }
}

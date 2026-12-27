import type { Workspace } from './workspace.ts'
import { $, btn, comma, download, esc, fmt, icon, pressed, toast } from './ui.ts'
import {
  check,
  inputPoint,
  message,
  rangeOK,
  type PointReading,
  type Bounds,
  type Cloud,
  type Location,
  type Scalar,
} from './model.ts'
import { boxFrom } from './grid.ts'
import { planeDetails, planeStatus } from './flatness-ui.ts'
import { checkFlatness, primaryContact, type FlatnessRule, type FlatnessSpec } from './flatness.ts'
import { aborted } from './client.ts'
import { closeDrawer, closeMenu, onDrawer, showDrawer } from './shell.ts'
import type { XY, Viewport } from './view.ts'
import {
  geometry,
  gridDistance,
  planeReadings,
  type GeometryTool,
  type Reading,
  type Result,
} from './dimensions.ts'
import { guidesFor, measuredAxis, sectionMeasure, type ProfileTool } from './profile-tools.ts'
import { gridAxes, spatialAxes, type Axes, type Scale } from './scale.ts'
import { calibrate } from './calibrate.ts'
import { newBook } from './standard-file.ts'
import { measurementCSV, type Mark } from './measurement-csv.ts'
import { paintFit, paintMarks, paintContacts } from './marks.ts'
import { location } from './transect.ts'
import { sourceColumn } from './section-path.ts'

import {
  cloudTools,
  depthTools,
  gridTools,
  profileTools,
  profiled,
  type Tool,
  type RulerState,
  type Plot,
} from './project-measure.ts'
type Domain = 'grid' | 'cloud' | 'profile'
const names: Record<Tool, string> = {
  distance: '两点距离',
  angle: '三点角度',
  area: '多边形面积',
  line: '直线拟合',
  circle: '圆拟合',
  deltaZ: '高度差',
  space: '空间距离',
  plane: '平面拟合',
  difference: '两点差值',
  step: '台阶高度',
  groove: '沟槽 / 峰宽',
  extrema: '峰谷与间距',
  profileLine: '截面直线拟合',
  arc: '圆弧拟合',
}
const count = (key: Tool) =>
  key === 'step' ? 4 : ['angle', 'circle', 'area', 'plane'].includes(key) ? 3 : 2
const number = (m: Reading) =>
  (m.unit === '点' ? comma(m.value) : fmt(m.value, 4)) +
  (!m.unit || m.unit === '°' || m.name === '有效点' ? '' : ' ') +
  (m.name === '有效点' ? '' : m.unit)
const visible = (result: Result) =>
  result.assessment
    ? [{ name: '平面度', text: planeStatus(result) }]
    : result.readings.filter(m => !m.extra).map(m => ({ name: m.name, text: number(m) }))
const detail = (r: Result) => r.readings.map(m => m.name + ' ' + number(m)).join(' · ')

export class Ruler {
  readonly standards = newBook()
  private ws: Workspace
  private domain: Domain = 'grid'
  private tool: Tool = 'distance'
  private marks: Mark[] = []
  private cal: Scale = {}
  get scaleValues() {
    return this.cal
  }
  get anchors() {
    return this.active ? this.marks : []
  }
  private pendingProfile?: { pins: number[]; plot: Extract<Plot, { kind: 'section' }> }
  snapshot(): RulerState | undefined {
    if (!this.active) return
    const { domain, tool, marks } = this
    if (domain === 'grid')
      return {
        domain,
        tool,
        pins: marks.map(m => ({ channel: m.channel as Scalar, line: m.line!, col: m.col! })),
      }
    if (domain === 'profile') return { domain, tool, pins: marks.map(m => m.index ?? m.col!) }
    const scene = this.ws.scene!
    check(scene.loaded && !scene.presentation, '请先切换到原始点云再保存测量')
    return {
      domain,
      tool,
      pins: marks.map(m => {
        const index = m.index
        if (index === undefined) return { source: m.inputIndex }
        return m.line == null
          ? { index, source: inputPoint(scene.source!, index) }
          : { index, pixel: { line: m.line, col: m.col! } }
      }),
    }
  }
  restore(state: RulerState, plot?: Plot, readings: PointReading[] = []) {
    this.choose(state.tool)
    if (state.domain === 'profile' && plot?.kind === 'section') {
      this.pendingProfile = { pins: state.pins, plot }
    } else if (state.domain === 'grid') {
      if (this.boxTool && state.pins.length === 2) this.box(boxFrom(state.pins[0], state.pins[1]))
      else for (const p of state.pins) this.pickGrid(p, p.channel)
    } else if (state.domain === 'cloud') {
      const c = this.ws.scene!.source!
      const originals = new Map(readings.map(p => [p.id, p]))
      const matches = state.pins.every(({ index, pixel, source }) =>
        index === undefined
          ? originals.has(source!) && rangeOK(originals.get(source!)!.xyz[2], this.ws.settings)
          : index < c.xyz.length / 3 &&
            (pixel
              ? c.origin?.[index * 2] === pixel.col && c.origin[index * 2 + 1] === pixel.line
              : inputPoint(c, index) === source),
      )
      if (!matches) {
        toast('当前采样点与工程不一致，未恢复点云测量')
        return
      }
      for (const p of state.pins) {
        if (p.index === undefined) this.pickReading(originals.get(p.source!)!)
        else this.pickCloud(p.index, c)
      }
    }
  }
  setScale(scale: Scale) {
    if (JSON.stringify(scale) !== JSON.stringify(this.cal)) {
      this.planeRule = undefined
      this.ws.series.resetScale()
      this.ws.surface.resetScale()
    }
    this.cal = { ...scale }
    this.ws.legend()
  }
  get profileSelection() {
    if (!this.profile || this.section?.path || this.marks.length !== this.target) return
    return { tool: this.tool as ProfileTool, pins: this.marks.map(m => m.col!) }
  }
  calibrateCloud(owner: HTMLButtonElement, onChange: () => void) {
    const { ds } = this.ws
    const keys: (keyof Scale)[] =
      ds.kind === 'points' ? ['xyz'] : [ds.axis || ds.paired ? 'x' : 'column', 'pitch', 'z']
    calibrate(
      this.ws,
      keys,
      scale => {
        this.setScale(scale)
        onChange()
      },
      owner,
    )
  }
  private planeRule?: FlatnessRule
  get flatness(): FlatnessSpec | undefined {
    if (!this.active || !this.boxTool || !this.planeRule || this.marks.length !== 2) return
    const [a, b] = this.marks.map(p => ({ line: p.line!, col: p.col! }))
    return { box: boxFrom(a, b), rule: this.planeRule }
  }
  loadFlatness(spec: FlatnessSpec, locate: boolean) {
    this.choose('plane')
    this.planeRule = spec.rule
    this.grid.view.frameArea(spec.box)
    this.box(spec.box, locate)
  }
  private applyFlatness(rule?: FlatnessRule) {
    const { ds, settings } = this.ws
    const box = this.grid.overlays.box
    check(box && this.result?.plane, '请先框选平面')
    this.planeRule = rule ? checkFlatness(ds, settings, this.cal, { box, rule }).rule : undefined
    this.result = planeReadings(this.result.plane, 'mm', false, this.planeRule)
    this.render()
  }
  private result?: Result
  private task?: AbortController
  private hint = ''
  private key = ''
  active = false
  get profile() {
    return this.active && this.domain === 'profile'
  }
  get caption() {
    if (!this.active || !this.result) return ''
    const isolated = this.cloud ? this.ws.scene?.presentation?.isolated : 0
    return (
      (isolated ? '区域 ' + isolated + ' · ' : '') +
      (this.leveled ? '校正坐标 · ' : '') +
      this.label(this.tool) +
      '   ' +
      visible(this.result)
        .map(m => m.name + ' ' + m.text)
        .join('    ')
    )
  }
  private get cloud() {
    return this.domain === 'cloud'
  }
  private get boxTool() {
    return this.domain === 'grid' && this.tool === 'plane'
  }
  private get grid() {
    return this.ws.grid!
  }
  private get section() {
    return this.ws.measure?.sectionData
  }
  private get target() {
    return this.boxTool ? 2 : count(this.tool)
  }
  private get multi() {
    return ['line', 'circle', 'area', 'plane'].includes(this.tool) && !this.boxTool
  }
  private get depth() {
    return this.tool === 'space' || this.tool === 'deltaZ' || this.tool === 'plane' || this.cloud
  }
  private get zName() {
    if (this.leveled) return 'H'
    return this.ws.ds.paired ? 'R' : 'Z'
  }
  private get leveled() {
    const scene = this.ws.scene
    return this.cloud && scene?.transformed && !!scene.presentation?.result.datum
  }
  private get numeric() {
    const ordinate = this.ws.ds.ordinate
    if (ordinate) return ordinate === 'range' || ordinate === 'z'
    return this.section?.channel !== 'image' && !!this.ws.settings.height
  }
  constructor(ws: Workspace) {
    this.ws = ws
    if (ws.ds.reference || ws.ds.strip) this.cal = { column: 0.1, pitch: 0.1, z: 0.1 }
    if (ws.ds.gauge) this.cal = { xyz: 1 }
    if (ws.ds.cut) this.cal = { ...ws.ds.cut.scale }
    if (ws.ds.pathScale) this.cal = { ...ws.ds.pathScale }
    const { signal } = ws
    const click = (id: string, f: () => void) => $(id).addEventListener('click', f, { signal })
    click('ruler', () => (this.active ? this.close() : this.open()))
    click('rulerClose', () => this.close())
    click('rulerUndo', () => this.undo())
    click('rulerReset', () => this.clear())
    click('rulerSave', () => this.save())
    click('rulerScale', () => this.scale())
    click('rulerValue', () => this.details())
    $('rulerTool').addEventListener(
      'change',
      () => {
        this.choose($<HTMLSelectElement>('rulerTool').value as Tool)
        $('rulerTool').blur()
      },
      { signal },
    )
    signal.addEventListener('abort', () => this.close(), { once: true })
  }
  private signature() {
    const { floor, ceiling, missing, pitch, step, offset, reverse, scan } = this.ws.settings
    return JSON.stringify([floor, ceiling, missing, pitch, step, offset, reverse, scan])
  }
  mode() {
    $('ruler').hidden = this.ws.mode === 'passes'
    if (this.active && ($('ruler').hidden || this.cloud !== (this.ws.mode === 'cloud'))) this.close()
  }
  refresh() {
    if (!this.active) return
    if (this.signature() !== this.key && this.depth) this.clear()
    this.key = this.signature()
  }
  private open() {
    this.ws.slice?.close()
    if (this.ws.mode === 'cloud' && this.ws.measure?.active) this.ws.measure.show('none')
    closeDrawer()
    closeMenu()
    this.ws.series.close()
    this.ws.surface.close()
    this.ws.sync.close()
    if (this.ws.mode === 'cloud') this.ws.scene?.raw()
    this.ws.process.beginMeasure()
    this.ws.process.clearTrace()
    if (this.ws.review.active) this.ws.review.close()
    this.choose(
      this.ws.mode === 'cloud'
        ? 'space'
        : this.ws.measure?.tool === 'section'
          ? 'difference'
          : 'distance',
    )
  }
  close(switchingTool = false) {
    this.pendingProfile = undefined
    if (!this.active) return
    this.task?.abort()
    this.task = undefined
    this.active = false
    this.planeRule = undefined
    this.ws.scene?.updateToggle()
    this.marks = []
    this.result = undefined
    if (this.domain === 'grid') this.grid.setTool('none')
    if (this.ws.measure) {
      this.ws.measure.chart.annotate()
      this.ws.measure.chart.pick = undefined
    }
    if (this.domain === 'profile' && this.ws.grid) {
      this.grid.overlays.paint = undefined
      this.grid.refresh()
    }
    if (onDrawer(btn('rulerValue')) || onDrawer(btn('rulerScale'))) closeDrawer()
    $('rulerBar').hidden = true
    $('sceneMeasure').hidden = true
    $('scene').classList.remove('measuring')
    pressed(btn('ruler'), false)
    if (!switchingTool) this.ws.process.endMeasure()
  }
  private label(key: Tool) {
    if (this.profile && !this.numeric) {
      if (key === 'step') return '平台均值差'
      if (key === 'groove') return '半高宽'
    }
    if (key === 'plane' && !this.cloud) return '框选拟合平面'
    if (key === 'deltaZ' && this.leveled) return '法向高度差'
    return names[key]
  }
  private options() {
    const group = (label: string, keys: Tool[]) =>
      `<optgroup label="${label}">${keys.map(k => `<option value="${k}">${this.label(k)}</option>`).join('')}</optgroup>`
    const grid = this.ws.ds.kind !== 'profile'
    const el = $<HTMLSelectElement>('rulerTool')
    el.innerHTML = this.cloud
      ? group('点云', cloudTools)
      : (grid ? group('图像', gridTools) : '') +
        (grid && this.ws.settings.height ? group('高度', depthTools) : '') +
        group('剖面', this.numeric ? profileTools : profileTools.slice(0, 4))
    el.value = this.tool
  }
  private choose(tool: Tool) {
    this.close(true)
    this.domain = this.ws.mode === 'cloud' ? 'cloud' : profiled(tool) ? 'profile' : 'grid'
    this.tool = tool
    const plot = this.ws.measure
    if (this.domain === 'grid' && this.depth && this.ws.mode === 'image') this.ws.setMode('compare')
    if (this.domain === 'profile' && plot?.tool !== 'section') plot?.show('section')
    if (this.domain === 'grid' && plot?.active) plot.show('none')
    this.active = true
    this.ws.scene?.updateToggle()
    this.key = this.signature()
    pressed(btn('ruler'), true)
    $('rulerBar').hidden = false
    $('scene').classList.toggle('measuring', this.cloud)
    if (this.domain === 'grid') this.grid.setTool(this.boxTool ? 'plane' : 'ruler')
    if (!this.cloud)
      this.grid.overlays.paint = (ctx, v, channel) => {
        if (this.profile && this.section?.channel !== channel) return
        this.paintGrid(ctx, v)
      }
    if (this.profile) plot!.chart.pick = (i, replace) => this.pickSection(i, replace)
    this.options()
    this.clear()
  }
  sectionReady() {
    if (!this.profile) return
    const pending = this.pendingProfile
    this.pendingProfile = undefined
    if (!this.numeric && (this.tool === 'arc' || this.tool === 'profileLine')) this.tool = 'difference'
    this.options()
    this.clear()
    const s = this.section
    if (!pending || !s) return
    const { pins, plot } = pending
    const same = (a: Location, b: Location) => a.col === b.col && a.line === b.line
    if (
      plot.channel !== s.channel ||
      (plot.path
        ? !s.path || !same(plot.path.a, s.path.a) || !same(plot.path.b, s.path.b)
        : !!s.path || s.line !== plot.line)
    )
      return
    if (pins.some(i => !s.valid[i] || !Number.isFinite(s.values[i]))) {
      toast('剖面测量点无效，未恢复测量')
      return
    }
    for (const i of pins) this.pickSection(i)
  }
  clear() {
    this.planeRule = undefined
    this.marks = []
    if (this.boxTool && this.ws.grid) delete this.grid.overlays.box
    this.calculate()
  }
  undo() {
    if (!this.marks.length) return
    this.marks.pop()
    if (this.boxTool) delete this.grid.overlays.box
    this.calculate()
  }
  private add(mark: Mark) {
    if (!this.multi && this.marks.length === this.target) {
      this.marks = []
      if (this.boxTool) delete this.grid.overlays.box
    }
    if (this.marks.length >= 256) {
      toast('一次最多选择 256 个点')
      return
    }
    const same = (p: Mark) =>
      mark.inputIndex !== undefined
        ? p.inputIndex === mark.inputIndex
        : p.col === mark.col && p.line === mark.line && p.index === mark.index
    if (this.multi ? this.marks.some(same) : this.marks.length && same(this.marks.at(-1)!)) return
    this.marks.push(mark)
    this.calculate()
  }
  private pickSection(i: number, replace?: number) {
    const s = this.section
    if (!this.profile || !s) return
    if (!s.valid[i] || !Number.isFinite(s.values[i])) {
      toast('此处没有有效值')
      return
    }
    const { line, col } = location(s, i)
    const mark: Mark = {
      raw: { x: sourceColumn(s, i, col), y: s.y?.[i] ?? line, z: s.values[i] },
      col,
      line,
      index: s.path ? i : undefined,
      record: s.path?.frame && s.path.row ? { frame: s.path.frame[i], row: s.path.row[i] } : undefined,
      channel: s.channel,
    }
    if (replace === undefined) this.add(mark)
    else if (this.marks[replace]) {
      this.marks[replace] = mark
      this.calculate()
    }
  }
  pickReading({ id, xyz: [x, y, z], acquisition, intensity }: PointReading) {
    if (!this.active || !this.cloud || this.ws.scene?.presentation || this.ws.ds.kind !== 'points')
      return
    this.add({ raw: { x, y, z }, inputIndex: id, channel: 'points', acquisition, intensity })
  }
  pickCloud(index: number, c: Cloud) {
    if (!this.active || !this.cloud) return
    const col = c.origin?.[index * 2],
      line = c.origin?.[index * 2 + 1]
    const { ds, scene } = this.ws
    const raw = {
      x: !scene?.transformed && col != null && !ds.paired && !ds.axis ? col : c.xyz[3 * index],
      y: !scene?.transformed && line != null && !ds.coordinates ? line : c.xyz[3 * index + 1],
      z: c.xyz[3 * index + 2],
    }
    const inputIndex = c.sourceIds ? inputPoint(c, index) : undefined
    const intensity = scene?.source?.intensity?.[scene.presentation?.ids[index] ?? index]
    this.add({
      raw,
      index,
      line,
      col,
      inputIndex,
      intensity,
      channel: line == null ? 'points' : 'height',
    })
  }
  private mark({ col, line }: Location): Mark {
    return {
      col,
      line,
      channel: this.depth || this.ws.mode === 'height' ? 'height' : 'image',
      raw: { x: col, y: line, z: 0 },
    }
  }
  pickGrid(at: Location, channel: Scalar) {
    if (this.active && this.domain === 'grid') {
      const mark = this.mark(at)
      if (!this.depth) mark.channel = channel
      this.add(mark)
    }
  }
  box(box: Bounds, locate = false) {
    if (!this.boxTool) return
    this.marks = [
      this.mark({ col: box.left, line: box.top }),
      this.mark({ col: box.right - 1, line: box.bottom - 1 }),
    ]
    this.calculate(locate)
  }
  private axes(): Axes {
    const { ds, settings, scene } = this.ws
    if (this.cloud && scene?.transformed)
      return { x: 1, y: 1, z: 1, unit: scene.presentation!.result.axes.unit }
    if (this.tool === 'deltaZ') {
      const z = ds.kind === 'points' ? this.cal.xyz : this.cal.z
      return { x: 1, y: 1, z: z ?? 1, unit: z ? 'mm' : '原始单位' }
    }
    return this.depth ? spatialAxes(ds, settings, this.cal) : gridAxes(this.cal)
  }
  private scaleKeys(): (keyof Scale)[] {
    if (this.ws.process.measuring) return []
    const { ds } = this.ws
    if (ds.kind === 'points') return ['xyz']
    if (this.tool === 'deltaZ') return ['z']
    if (this.profile) {
      const s = this.section
      if (s?.path) {
        if (this.tool === 'step') return this.numeric ? ['z'] : []
        const keys: (keyof Scale)[] = []
        if (s.path.a.col !== s.path.b.col) keys.push('column')
        if (s.path.a.line !== s.path.b.line) keys.push('pitch')
        if (this.numeric) keys.push('z')
        return keys
      }
      const k: keyof Scale =
        s &&
        measuredAxis(
          this.tool as ProfileTool,
          s,
          this.marks.map(m => m.col!),
        )
          ? 'x'
          : 'column'
      if (this.tool === 'step') return this.numeric ? ['z'] : []
      if (!this.numeric) return [k]
      return [k, 'z']
    }
    if (this.depth) return [ds.axis || ds.paired ? 'x' : 'column', 'pitch', 'z']
    return ['column', 'pitch']
  }
  private referenceSpan(keys: (keyof Scale)[]): Scale {
    if (!this.result) return {}
    const [a, b] = this.marks
    const span: Scale = {}
    const put = (k: keyof Scale, v: number) => {
      if (keys.includes(k) && Number.isFinite(v) && Math.abs(v) > 0) span[k] = Math.abs(v)
    }
    if (this.tool === 'step') {
      put('z', this.result.readings[0].value / (this.cal.z ?? 1))
      return span
    }
    if (!a || !b || !['space', 'deltaZ', 'difference', 'distance'].includes(this.tool)) return span
    const x = b.raw.x - a.raw.x,
      y = b.raw.y - a.raw.y,
      z = b.raw.z - a.raw.z
    if (keys.includes('xyz')) put('xyz', this.tool === 'deltaZ' ? z : Math.hypot(x, y, z))
    else {
      if (this.tool !== 'deltaZ') {
        put('x', x)
        put('column', b.col! - a.col!)
        put('pitch', y)
      }
      if (this.tool !== 'distance') put('z', z)
    }
    return span
  }
  private scale() {
    const [a, b] = this.marks
    const d =
      this.tool === 'distance' && a && b ? Math.hypot(b.raw.x - a.raw.x, b.raw.y - a.raw.y) : undefined
    const keys = this.scaleKeys()
    calibrate(
      this.ws,
      keys,
      next => {
        this.setScale(next)
        this.calculate()
      },
      btn('rulerScale'),
      this.referenceSpan(keys),
      d,
    )
  }

  private calculate(locate = false) {
    this.task?.abort()
    this.task = undefined
    this.result = undefined
    this.hint = ''
    if (!this.active) return
    if (this.profile) this.ws.measure!.chart.annotate(guidesFor(this.marks.map(p => p.index ?? p.col!)))
    if (this.marks.length < this.target) {
      this.render()
      return
    }
    if (this.domain === 'grid' && this.depth) {
      void this.sample(locate)
      return
    }
    try {
      if (this.profile) {
        check(this.section, '等待剖面数据')
        const result = sectionMeasure(
          this.tool as ProfileTool,
          this.section,
          this.marks.map(p => p.index ?? p.col!),
          this.cal,
          this.ws.measure!.yName,
          this.numeric,
          this.ws.settings.step,
        )
        this.ws.measure!.chart.annotate(result.guides)
        this.result = result
      } else if (this.tool === 'distance') {
        this.result = gridDistance(this.marks[0].raw, this.marks[1].raw, this.cal)
      } else
        this.result = geometry(
          this.tool as GeometryTool,
          this.marks.map(p => p.raw),
          this.axes(),
          this.zName,
        )
    } catch (e) {
      this.hint = message(e)
    }
    this.render()
  }
  private async sample(locate: boolean) {
    const { client, settings } = this.ws
    const task = (this.task = new AbortController())
    const marks = this.marks.slice()
    this.hint = this.boxTool ? '拟合中…' : '读取中…'
    this.render()
    const axes = this.axes()
    try {
      if (this.boxTool) {
        const [a, b] = marks.map(p => ({ col: p.col!, line: p.line! }))
        const box = (this.grid.overlays.box = boxFrom(a, b))
        check(box.right - box.left >= 2 && box.bottom - box.top >= 2, '请选择至少两行、两列')
        const plane = await client.call('plane', { settings, box, axes }, task.signal, (done, total) => {
          if (task.signal.aborted) return
          this.hint = '拟合中 · ' + Math.floor((done * 100) / total) + '%'
          $('rulerProgress').textContent = this.hint
        })
        if (task.signal.aborted) return
        this.result = planeReadings(plane, axes.unit, false, this.planeRule)
        const at = primaryContact(plane)
        if (locate && at) this.grid.go(at.line, at.col)
      } else {
        const data = await Promise.all(
          marks.map(p =>
            client.call('probe', { at: { line: p.line!, col: p.col! }, settings }, task.signal),
          ),
        )
        if (task.signal.aborted) return
        const bad = data.findIndex(p => !p.valid)
        check(bad < 0, '第 ' + (bad + 1) + ' 点没有有效高度')
        this.marks.forEach((m, i) => {
          const p = data[i]
          m.raw = { x: p.x ?? p.col, y: p.y ?? p.line, z: p.value! }
        })
        this.result = geometry(
          this.tool as GeometryTool,
          this.marks.map(p => p.raw),
          axes,
          this.zName,
        )
      }
      this.hint = ''
    } catch (e) {
      if (task.signal.aborted || aborted(e)) return
      this.hint = message(e)
    } finally {
      if (this.task === task) {
        this.task = undefined
        this.render()
      }
    }
  }
  private progress() {
    if (this.hint) return this.hint
    const n = this.marks.length
    if (this.boxTool) return n ? '选择对角点' : '框选平面'
    if (this.tool === 'step') return (n >= 2 ? '平台 B' : '平台 A') + ' · 选两端'
    if (this.tool === 'groove') return n ? '选择另一侧边缘' : '选择两侧边缘'
    if (this.profile) return n ? '选择终点' : '在曲线上选两点'
    if (this.tool === 'angle' && n === 1) return '选择角的顶点'
    return n + '/' + this.target + ' 点'
  }
  private render() {
    if (!this.active) return
    const n = this.marks.length
    btn('rulerReset').disabled = btn('rulerUndo').disabled = !n
    btn('rulerSave').disabled = !this.result
    const keys = this.scaleKeys()
    $('rulerScale').hidden = !keys.length || !!this.ws.ds.encoderScan
    $('rulerScale').textContent = keys.length && keys.every(k => this.cal[k]) ? '标定 · mm' : '标定'
    $('rulerProgress').hidden = !!this.result
    $('rulerProgress').classList.toggle('invalid', !!this.hint && !this.task)
    $('rulerProgress').textContent = this.result ? '' : this.progress()
    const value = btn('rulerValue')
    value.hidden = !this.result
    value.dataset.state = this.result?.assessment?.status ?? ''
    if (this.result) {
      value.innerHTML =
        visible(this.result)
          .map(m => `<span>${esc(m.name)} <b>${esc(m.text)}</b></span>`)
          .join('') + icon('down')
      value.title = [planeStatus(this.result), detail(this.result)].filter(Boolean).join(' · ')
      value.setAttribute('aria-label', '测量详情 · ' + value.title)
    } else value.replaceChildren()
    if (onDrawer(value)) {
      if (this.result) this.details(true)
      else closeDrawer()
    }
    if (this.cloud) this.ws.scene?.drawMeasures()
    else this.grid.refresh()
  }
  private details(force = false) {
    if (!this.result) return
    const plane = planeDetails(this.ws.ds, this.result, this.boxTool && this.axes().unit === 'mm')
    const rows = (readings: Reading[]) =>
      readings.map(m => `<dt>${esc(m.name)}</dt><dd>${esc(number(m))}</dd>`).join('')
    const grade = this.result.assessment
    const list = rows(this.result.readings.filter(m => !m.group))
    const vectors = rows(this.result.readings.filter(m => m.group === 'details'))
    const note =
      this.tool === 'plane'
        ? (this.leveled ? '倾角以校正后的 UV 平面为基准。' : '倾角以 XY 平面为基准。') + plane.note
        : this.tool === 'groove'
          ? '以两端连线为基线，在最大偏离量的一半处插值取宽度。'
          : this.tool === 'step'
            ? '按选点顺序，用平台 B 的有效均值减去平台 A 的有效均值。'
            : this.tool === 'angle'
              ? '以第二点为顶点。'
              : this.tool === 'line' || this.tool === 'profileLine'
                ? '倾角以' +
                  (this.profile ? '剖面横轴' : '图像列号递增') +
                  '方向为基准。残差为点到拟合直线的垂距。'
                : this.tool === 'circle' || this.tool === 'arc'
                  ? '以最小二乘法拟合圆，残差按径向距离计算。'
                  : ''
    const relative = this.result.readings.some(m => m.unit === '相对单位')
    const mode = this.domain === 'grid' && !this.depth ? '按像素中心在图像平面测量。' : ''
    showDrawer(
      btn('rulerValue'),
      this.label(this.tool),
      `<fieldset><dl>${list}</dl>${plane.links}${grade?.note ? '<p>' + esc(grade.note) + '</p>' : ''}${plane.form}${vectors ? ' <details><summary>' + (grade ? '拟合详情' : '中心与法向') + '</summary><dl>' + vectors + '</dl></details>' : ''}${!grade && (note || mode) ? '<p>' + note + mode + '</p>' : ''}
      ${relative ? '<p>坐标未完整标定，结果按原始值与显示间距计算。</p>' : ''}</fieldset>`,
      force,
    )
    if (onDrawer(btn('rulerValue')))
      plane.bind(
        (line, col) => this.grid.go(line, col),
        rule => this.applyFlatness(rule),
      )
  }
  private paintGrid(ctx: CanvasRenderingContext2D, v: Viewport) {
    if (!this.active || !this.marks.length) return
    const pts = this.marks.map(p => v.to(p.line! + 0.5, p.col! + 0.5))
    const cursor = this.grid.overlays.cursor
    const preview =
      cursor && this.marks.length < this.target && !this.profile
        ? v.to(cursor.line + 0.5, cursor.col + 0.5)
        : undefined
    if (this.result && !this.profile && !(this.ws.ds.coordinates && this.depth))
      paintFit(ctx, v, this.result, this.axes())
    paintMarks(ctx, this.profile ? 'line' : (this.tool as GeometryTool), pts, preview)
    if (this.result?.assessment && this.result.plane?.slab) paintContacts(ctx, v, this.result.plane.slab)
  }
  paintCloud(ctx: CanvasRenderingContext2D, project: (m: Mark) => XY) {
    if (this.active && this.cloud) paintMarks(ctx, this.tool as GeometryTool, this.marks.map(project))
  }
  private save() {
    if (!this.result) return
    const { ds, settings, baseName, scene } = this.ws
    const processed =
      this.cloud && scene?.presentation && scene.source
        ? { view: scene.presentation, source: scene.source }
        : undefined
    const csv = measurementCSV(
      this.tool,
      this.domain,
      this.result,
      this.marks,
      ds,
      settings,
      this.cal,
      processed,
      this.cloud ? scene?.source?.trace : undefined,
    )
    download(
      new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
      baseName + '-' + this.tool + '.csv',
    )
  }
}

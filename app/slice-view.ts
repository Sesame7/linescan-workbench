import type { Workspace } from './workspace.ts'
import { type Camera, type Pose, type layout } from './camera.ts'
import { Chart } from './chart.ts'
import { clamp, message } from './model.ts'
import { pair, readout } from './grid.ts'
import { aborted } from './client.ts'
import { $, btn, input, pressed, download, fmt, comma, toast } from './ui.ts'
import { closeMenu, closeDrawer } from './shell.ts'
import { axisNames, plotAxes, type Axis, type Slice } from './slice.ts'

export class SliceView {
  active = false
  private ws: Workspace
  private chart: Chart
  private task?: AbortController
  private normal: Axis = 1
  private center?: number
  private width?: number
  private data?: Slice
  private selected = -1
  private timer = 0
  private key = ''
  get ready() {
    return !!this.data?.total && !this.task
  }
  constructor(ws: Workspace) {
    this.ws = ws
    const { signal } = ws
    this.chart = new Chart(i => this.hover(i), signal)
    $('togglePlot').hidden = false
    $('togglePlot').addEventListener('click', () => (this.active ? this.close() : this.open()), {
      signal,
    })
    $('plotClose').addEventListener('click', () => this.close(), { signal })
    for (const id of ['saveSection', 'plotExport'])
      $(id).addEventListener('click', () => this.save(), { signal })
    signal.addEventListener('abort', () => this.close())
  }
  private open() {
    readout([])
    closeMenu()
    closeDrawer()
    const ws = this.ws
    ws.ruler.close()
    ws.process.close()
    this.active = true
    ws.scene!.updateToggle()
    pressed(btn('togglePlot'), true)
    $('graph').classList.remove('full')
    $('graph').hidden = $('plotClose').hidden = false
    $('surfaceOpen').hidden = $('seriesOpen').hidden = true
    const mesh = ws.scene!.mesh
    $('plotTools').innerHTML =
      `<select id="sliceAxis" aria-label="切面"><option value="1">XZ</option><option value="0">YZ</option><option value="2">XY</option></select>
    <label class="pair"><span id="normalName"></span><input type="number" step="any" id="sliceCenter" aria-label="剖切位置"></label>
    <input type="range" id="sliceSlider" min="0" max="1000" step="1" aria-label="移动切面">
    ${mesh ? '' : '<label class="pair">厚度<input id="sliceWidth" type="number" min="0" step="any" aria-label="切片厚度"></label>'}`
    const axis = $<HTMLSelectElement>('sliceAxis')
    axis.value = String(this.normal)
    axis.onchange = () => {
      this.normal = Number(axis.value) as Axis
      this.center = this.width = undefined
      this.request()
    }
    input('sliceSlider').oninput = () => {
      const f = input('sliceSlider').valueAsNumber / 1000,
        s = this.data
      if (!s) return
      this.center = s.min + f * (s.max - s.min)
      input('sliceCenter').value = String(this.center)
      this.request()
    }
    for (const el of [input('sliceWidth'), input('sliceCenter')]) {
      if (!el) continue
      el.onkeydown = e => {
        if (e.key === 'Enter') el.blur()
      }
      el.onchange = () => {
        const v = el.valueAsNumber
        if (el.id === 'sliceWidth') this.width = Number.isFinite(v) && v > 0 ? v : undefined
        else this.center = Number.isFinite(v) ? v : undefined
        this.request()
      }
    }
    this.request()
  }
  private cancel() {
    this.task?.abort()
    this.task = undefined
    window.clearTimeout(this.timer)
  }
  close() {
    if (!this.active) return
    this.cancel()
    this.data = undefined
    this.active = false
    readout([])
    this.chart.set()
    this.selected = -1
    this.ws.scene?.drawMeasures()
    this.ws.scene?.updateToggle()
    $('plotTools').replaceChildren()
    $('graph').hidden = true
    $('plotError').hidden = true
    pressed(btn('togglePlot'), false)
  }
  pick(k: number) {
    const xyz = this.ws.scene!.range?.xyz
    if (!xyz || k < 0) return
    this.center = xyz[k * 3 + this.normal]
    this.request()
  }
  private signature() {
    const { floor, ceiling, missing } = this.ws.settings
    return JSON.stringify([this.ws.scene?.mesh, floor, ceiling, missing])
  }
  refresh() {
    if (this.active && this.key !== this.signature()) this.request()
  }
  private request() {
    this.cancel()
    this.key = this.signature()
    this.selected = -1
    this.chart.set()
    this.ws.scene?.drawMeasures()
    btn('plotExport').disabled = true
    $('plotError').hidden = true
    $('plotStats').textContent = '读取中…'
    $('normalName').textContent = axisNames[this.normal]
    const task = (this.task = new AbortController())
    this.timer = window.setTimeout(() => void this.run(task), 50)
  }
  private save() {
    closeMenu()
    if (!this.ready) return
    const task = (this.task = new AbortController())
    btn('plotExport').disabled = true
    void this.run(task, true)
  }
  private async run(task: AbortController, exportCSV = false) {
    const ws = this.ws,
      { signal } = task
    try {
      const s = await ws.client.call(
        'slice',
        {
          normal: this.normal,
          center: this.center,
          thickness: this.width,
          mesh: ws.scene!.mesh,
          settings: ws.settings,
          exportCSV,
        },
        signal,
        (d, n) => {
          if (exportCSV && !signal.aborted)
            $('plotStats').textContent = '导出 ' + Math.round((d * 100) / n) + '%'
        },
      )
      if (signal.aborted) return
      if (s.csv) download(s.csv, ws.baseName + '-slice-' + axisNames[s.normal] + '.csv')
      s.csv = undefined
      this.data = s
      this.center = s.center
      const slider = input('sliceSlider')
      slider.disabled = s.max === s.min
      slider.value = String(
        slider.disabled ? 500 : Math.round(1000 * clamp((s.center - s.min) / (s.max - s.min), 0, 1)),
      )
      input('sliceCenter').value = String(s.center)
      input('sliceCenter').title = String(s.center)
      if (!s.mesh && $('sliceWidth')) {
        this.width = s.thickness
        input('sliceWidth').value = String(s.thickness)
        input('sliceWidth').title = String(s.thickness)
      }
      const [x, y] = plotAxes(s.normal)
      const n = s.xyz.length / 3
      const axis = new Float64Array(n),
        values = new Float64Array(n)
      for (let i = 0; i < n; i++) {
        axis[i] = s.xyz[i * 3 + x]
        values[i] = s.xyz[i * 3 + y]
      }
      this.chart.set({
        values,
        axis,
        mask: new Uint8Array(n).fill(1),
        xName: axisNames[x],
        yName: axisNames[y],
        scatter: s.mesh ? 'segments' : 'points',
      })
      $('plotStats').textContent =
        (s.total > s.ids.length ? '抽样 · ' : '') + comma(s.total) + (s.mesh ? ' 段 · 网格插值' : ' 点')
      $('plotStats').title = '原始坐标单位'
      if (!s.total) {
        $('plotError').hidden = false
        $('plotError').textContent = s.mesh ? '切面没有穿过三角形' : '范围内没有实测点'
      }
    } catch (e) {
      if (signal.aborted || aborted(e)) return
      if (exportCSV) toast(message(e))
      else {
        this.data = undefined
        $('plotError').hidden = false
        $('plotError').textContent = message(e)
      }
      $('plotStats').textContent = ''
    } finally {
      if (this.task === task) {
        this.task = undefined
        btn('plotExport').disabled = !this.ready
        ws.scene?.drawMeasures()
      }
    }
  }
  private hover(k: number) {
    this.selected = k
    const s = this.data
    if (s && k >= 0) {
      const id = s.ids[s.mesh ? k >> 1 : k]
      readout([
        pair(s.mesh ? '面' : '点', id),
        ...axisNames.map((axis, i) => pair(axis, fmt(s.xyz[3 * k + i], 5))),
      ])
    } else readout([])
    this.ws.scene?.drawMeasures()
  }
  draw(
    ctx: CanvasRenderingContext2D,
    transform: ReturnType<typeof layout>['point'],
    camera: Camera,
    pose: Pose,
  ) {
    const s = this.data
    if (!this.active || !s || this.task) return
    const xyz = s.xyz
    const at = (i: number) => camera.projectPoint(transform(xyz[i], xyz[i + 1], xyz[i + 2]), pose)
    ctx.lineCap = 'round'
    ctx.beginPath()
    for (let i = 0; i < xyz.length; i += 3) {
      const p = at(i)
      if (s.mesh && i % 6) ctx.lineTo(p.x, p.y)
      else {
        ctx.moveTo(p.x, p.y)
        if (!s.mesh) ctx.lineTo(p.x + 0.1, p.y)
      }
    }
    ctx.lineWidth = s.mesh ? 4 : 5
    ctx.strokeStyle = '#092637c5'
    ctx.stroke()
    ctx.lineWidth = s.mesh ? 2 : 3
    ctx.strokeStyle = '#ffbc53'
    ctx.stroke()
    if (this.selected < 0) return
    const p = at(3 * this.selected)
    ctx.beginPath()
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2)
    ctx.fillStyle = '#ff6663'
    ctx.fill()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 2
    ctx.stroke()
  }
}

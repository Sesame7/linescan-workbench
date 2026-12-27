import { $, btn, icon, input, fmt, download, toast, pressed } from './ui.ts'
import { clamp, message, type Bounds } from './model.ts'
import { aborted } from './client.ts'
import {
  frameBox,
  defaultLaser,
  laserLayout,
  laserReview,
  type LaserSpec,
  type LaserResult,
} from './laser.ts'
import { laserCSV, laserSectionCSV, laserNPZ } from './laser-output.ts'
import { laserForm, localBox } from './laser-form.ts'
import { outline } from './overlay.ts'
import type { Workspace } from './workspace.ts'

const pct = (n: number, total: number) => fmt((100 * n) / total, 2) + '%'
const value = (n?: number, u = '') => (n === undefined ? '—' : fmt(n, 4) + u)
export class LaserPanel {
  readonly channel = 'image'
  readonly canSave = true
  private ws: Workspace
  private draft: LaserSpec
  private frame: number
  origin: Bounds
  private form?: ReturnType<typeof laserForm>
  private task?: AbortController
  private result?: LaserResult
  constructor(ws: Workspace, box: Bounds, s?: LaserSpec) {
    this.ws = ws
    const { frame, roi } = localBox(ws.ds, box)
    this.origin = box
    this.frame = s?.frame ?? frame
    this.draft = s ?? { ...defaultLaser(ws.ds), roi }
  }
  get busy() {
    return !!this.task
  }
  get caption() {
    const r = this.result
    if (!r) return
    return (
      '激光线   帧 ' +
      this.frame +
      '   整体有效率 ' +
      pct(r.valid, r.total) +
      '   ' +
      r.review +
      ' 帧需复核'
    )
  }
  action() {
    return { kind: 'laser' as const, spec: this.form?.read() ?? this.draft }
  }
  suspend() {
    try {
      this.draft = this.action().spec
    } catch {}
    this.close()
    return this.draft
  }
  close() {
    this.task?.abort()
    this.task = undefined
    this.form = undefined
    this.result = undefined
    this.ws.grid!.setTool('none')
    $('surfaceExport').hidden = true
    $('surface').setAttribute('aria-busy', 'false')
  }
  box(b: Bounds) {
    this.form?.box(b)
  }
  start(run = false, locate?: number) {
    this.edit()
    if (run) void this.run(locate)
  }
  refresh() {
    this.ws.grid!.refresh()
  }
  private error(s: string) {
    $('dError').textContent = s
    $('dError').hidden = false
    $('dError').scrollIntoView({ block: 'nearest' })
  }
  edit(error = '') {
    this.close()
    const grid = this.ws.grid!
    grid.setTool('region')
    this.form = laserForm(
      this.ws,
      this.draft,
      this.frame,
      b => {
        grid.overlays.box = this.origin = b
        grid.refresh()
      },
      () => void this.run(),
    )
    $('surfaceBody').scrollTop = 0
    if (error) this.error(error)
  }
  private working(label: string) {
    this.close()
    const task = (this.task = new AbortController())
    $('surface').setAttribute('aria-busy', 'true')
    $('surfaceBody').innerHTML =
      `<div class="reviewState"><progress id="laserProgress" max="100" value="0" aria-label="光条提取进度"></progress><span>${label}</span><button id="laserCancel">取消</button></div>`
    $('laserCancel').onclick = () => this.edit()
    return task.signal
  }
  private async run(locate?: number) {
    try {
      this.draft = this.action().spec
    } catch (e) {
      this.error(message(e))
      return
    }
    const signal = this.working('正在提取光条')
    try {
      const result = await this.ws.client.call(
        'laser',
        { spec: this.draft, settings: this.ws.settings },
        signal,
        n => {
          if (!signal.aborted) $<HTMLProgressElement>('laserProgress').value = n
        },
      )
      if (!signal.aborted) {
        const ds = this.ws.ds
        const index =
          locate === undefined ? -1 : ds.first + Math.floor(locate / ds.rows) - result.frames[0].frame
        this.show(result, result.frames[index] ? index : result.worst)
      }
    } catch (e) {
      if (!signal.aborted && !aborted(e)) this.edit(message(e))
    }
  }
  export() {
    if (this.result) download(laserCSV(this.ws.ds, this.result), this.ws.baseName + '-laser.csv')
  }
  private async pack(r: LaserResult, index: number, open: boolean) {
    const signal = this.working('正在生成高度图')
    try {
      const blob = await laserNPZ(this.ws.ds, r, (n, t) => {
        if (signal.aborted) throw new Error('已取消')
        $<HTMLProgressElement>('laserProgress').value = (100 * n) / t
      })
      if (signal.aborted) return
      const name = this.ws.baseName + '-laser.npz'
      this.show(r, index)
      download(blob, name)
      if (open) this.ws.openDerived?.(new File([blob], name))
    } catch (e) {
      if (!signal.aborted) {
        this.show(r, index)
        toast(message(e))
      }
    }
  }
  private show(r: LaserResult, index: number) {
    this.close()
    this.result = r
    const { ws } = this,
      grid = ws.grid!,
      { spec: s, frames } = r
    const { count, start, first, last } = laserLayout(ws.ds, s)
    let visible = true
    $('surfaceExport').hidden = false
    $('surfaceBody').innerHTML = `<div id="dReport">
    <div class="sTop">
      <div class="sSummary"><strong id="dVerdict" class="${r.review ? 'warn' : 'ok'}">${r.review ? '复核 ' + r.review + ' 帧' : '提取完成'}</strong><span>${frames.length} 帧</span><button id="laserEdit">${icon('tune')}调整</button></div>
      <div class="sHeadline"><span id="laserCoverage">有效 ${pct(r.valid, r.total)}</span><button id="laserShow" aria-pressed="true">中心线</button></div>
      <div class="sPages" ${frames.length === 1 ? 'hidden' : ''}>
        <button id="laserPrev" aria-label="上一帧">${icon('prev')}</button>
        <label>帧 <input type="number" id="laserAt" aria-label="定位相机帧" min="${first}" max="${last}"></label>
        <button id="laserNext" aria-label="下一帧">${icon('next')}</button>
      </div>
      <div class="sActions"><span id="laserIssue" class="dWarning" hidden></span><button id="laserReview" ${!r.review || frames.length === 1 ? 'hidden' : ''}>下一处复核</button></div>
    </div>
    <div id="dAt"></div>
    <div class="sFoot"><button id="dSave">保存方案</button>
    <button id="laserFrameCSV">当前轮廓 CSV</button></div>
    ${r.valid ? '<div class="sButtons laserFiles"><button id="laserPack">导出 NPZ</button><button id="laserOpen" class="solid" title="下载 NPZ 并在当前窗口打开">保存并打开高度图</button></div>' : ''}
    </div>`
    $('surfaceBody').scrollTop = 0
    $('laserEdit').onclick = () => this.edit()
    $('dSave').onclick = () => btn('savePlan').click()
    $('laserShow').onclick = () => {
      visible = !visible
      pressed($('laserShow'), visible)
      grid.refresh()
    }
    $('laserFrameCSV').onclick = () =>
      download(laserSectionCSV(ws.ds, r, index), ws.baseName + '-laser-' + this.frame + '.csv')
    if (r.valid) {
      $('laserPack').onclick = () => void this.pack(r, index, false)
      $('laserOpen').onclick = () => void this.pack(r, index, true)
    }
    const at = input('laserAt')
    const move = (i: number) => {
      const f = frames[(index = clamp(i, 0, frames.length - 1))]
      const box = (this.origin = frameBox(ws.ds, (this.frame = f.frame), s.roi))
      at.value = String(f.frame)
      btn('laserNext').disabled = f.frame === last
      btn('laserPrev').disabled = f.frame === first
      const issue = laserReview(f, s, count)
        ? r.flags[index * count] === 1
          ? '缺帧'
          : f.valid < 3 || 100 * f.valid < s.minValid * count
            ? '有效点不足'
            : s.extend && f.outside
              ? '包含超标定范围的外推点'
              : '超过 10% 的峰值已饱和'
        : ''
      $('laserIssue').textContent = issue
      $('laserIssue').hidden = !issue
      $('dAt').innerHTML = [
        [frames.length > 1 ? '有效点' : '帧 ' + f.frame, f.valid + ' / ' + count],
        ['灰度阈值', value(f.level)],
        [s.vertical ? '拟合中心列' : '拟合中心行', value(f.center, ' px')],
        ['倾角', value(f.angle, '°')],
        ['拟合 RMS', value(f.rms, ' px')],
        ['平均宽度', value(f.width, ' px')],
        ['多峰 / 截断', f.ambiguous + ' / ' + f.clipped],
        ['饱和点', f.saturated],
        ...(s.calibration
          ? [
              ['高度区间', s.calibration.axis.low + ' – ' + s.calibration.axis.high + ' mm'],
              ['无标定 / ' + (s.extend ? '已外推' : '超范围'), f.uncalibrated + ' / ' + f.outside],
            ]
          : []),
      ]
        .map(([a, b]) => `<span>${a}</span><span>${b}</span>`)
        .join('')
      grid.overlays.paint = (ctx, v) => {
        if (!visible) return
        ctx.save()
        ctx.lineWidth = 1
        outline(ctx, v, box, 'rgba(45,229,195,.54)')
        const dy = (f.frame - ws.ds.first) * ws.ds.rows
        ctx.beginPath()
        let segment = false
        const b = v.area
        const begin = Math.max(0, (s.vertical ? b.top - dy : b.left) - start - 1)
        const end = Math.min(count, (s.vertical ? b.bottom - dy : b.right) - start + 1)
        for (let j = begin; j < end; j++) {
          const q = r.positions[index * count + j]
          if (!Number.isFinite(q)) {
            segment = false
            continue
          }
          const p = v.to(dy + (s.vertical ? j + start : q) + 0.5, (s.vertical ? q : j + start) + 0.5)
          if (!segment) ctx.moveTo(p.x, p.y)
          ctx.lineTo(p.x, p.y)
          segment = true
        }
        ctx.lineCap = 'round'
        ctx.lineWidth = 3.5
        ctx.strokeStyle = '#122020b0'
        ctx.stroke()
        ctx.lineWidth = 1.75
        ctx.strokeStyle = '#10eace'
        ctx.stroke()
        ctx.restore()
      }
      grid.view.frameArea(box, 0.92, 5)
      grid.refresh()
    }
    $('laserNext').onclick = () => move(index + 1)
    $('laserReview').onclick = () => {
      for (let i = 1; i <= frames.length; i++) {
        const next = (index + i) % frames.length
        if (laserReview(frames[next], s, count)) {
          move(next)
          break
        }
      }
    }
    $('laserPrev').onclick = () => move(index - 1)
    at.onchange = () => move(Number.isSafeInteger(at.valueAsNumber) ? at.valueAsNumber - first : index)
    move(index)
  }
}

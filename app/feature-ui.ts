import { $, all, btn, download, esc, fmt, icon, pressed } from './ui.ts'
import { message, recordAt, type Bounds, type Scalar } from './model.ts'
import { aborted } from './client.ts'
import { outline } from './overlay.ts'
import { captureForm, featureForm, suggestArea } from './feature-form.ts'
import { heightUnit, type FeatureSpec, type FeatureJob, type PartsFound } from './feature.ts'
import { featureCSV } from './feature-output.ts'
import type { Workspace } from './workspace.ts'

const pct = (n?: number) => (n === undefined ? '—' : fmt(100 * n, 2) + '%')
const description = (n: number) => (n > 0 ? '+' + n : String(n))
export class FeaturePanel {
  private ws: Workspace
  private capture?: ReturnType<typeof captureForm>
  private form?: ReturnType<typeof featureForm>
  private draft?: FeatureSpec
  private task?: AbortController
  private done?: { job: FeatureJob; result: PartsFound }
  private selected = -1
  private spread: boolean
  private z?: number
  origin: Bounds
  channel: Scalar

  constructor(ws: Workspace, box: Bounds, channel: Scalar) {
    this.ws = ws
    this.z = ws.ruler.scaleValues.z
    this.channel = channel
    this.origin = box
    this.spread = ws.ds.presets === 'in' || ws.ds.presets === 'out'
  }
  get caption() {
    const f = this.done?.result
    if (!f) return
    const item = f.items[this.selected]
    return [
      '部件定位',
      f.title,
      f.items.length + ' 处',
      item ? `行 ${item.line} · 列 ${item.col} · ${pct(item.score)}` : '最高相似度 ' + pct(f.best),
      item?.height !== undefined
        ? '中心高差 ' + fmt(item.height, 4) + ' ' + heightUnit(this.done!.job.scale)
        : '',
    ]
      .filter(Boolean)
      .join('   ')
  }
  get canSave() {
    return !!this.draft
  }
  get busy() {
    return !!this.task
  }
  action() {
    return { kind: 'feature' as const, spec: this.selection() }
  }
  selection() {
    if (this.form) return this.form.read()
    if (!this.draft) throw new Error('请先提取模板')
    return structuredClone(this.draft)
  }
  suspend() {
    if (this.form)
      try {
        this.draft = this.form.read()
      } catch {}
    this.close()
    return this.canSave
  }
  close() {
    this.task?.abort()
    this.task = undefined
    this.capture = undefined
    this.form = undefined
    this.done = undefined
    this.selected = -1
    this.ws.grid!.setTool('none')
    $('surfaceExport').hidden = true
    $('surface').setAttribute('aria-busy', 'false')
  }
  private area = (b: Bounds) => {
    this.ws.grid!.overlays.box = b
    this.ws.grid!.refresh()
  }
  box(b: Bounds) {
    this.form?.box(b)
    this.capture?.box(b)
  }
  start(s?: FeatureSpec, run = false, focus = false) {
    if (s) {
      this.draft = s
      this.channel = s.channel
      this.spread = !!s.spread
      const left = Math.floor((s.box.left + s.box.right - s.model.width) / 2)
      const top = Math.floor((s.box.top + s.box.bottom - s.model.height) / 2)
      this.origin = { left, top, right: left + s.model.width, bottom: top + s.model.height }
    }
    this.edit()
    if (run && this.draft) void this.run(focus)
  }
  refresh() {
    // A changed sampling filter or height calibration invalidates measurements.
    if (this.form)
      try {
        this.draft = this.form.read()
      } catch {}
    if (this.draft?.height && this.z !== this.ws.ruler.scaleValues.z) {
      this.draft.height = { low: null, high: null }
    }
    this.z = this.ws.ruler.scaleValues.z
    this.edit('数据参数已更改，请重新检测')
  }
  edit(error = '') {
    this.close()
    this.ws.grid!.setTool('region')
    if (!this.draft) {
      this.capture = captureForm(
        this.ws,
        this.origin,
        this.channel,
        this.spread,
        this.area,
        sample => void this.learn(sample),
      )
    } else {
      this.form = featureForm(
        this.ws,
        this.draft,
        this.origin,
        this.area,
        () => void this.run(),
        () => {
          this.draft = undefined
          this.edit()
        },
      )
    }
    $('surfaceBody').scrollTop = 0
    if (error) this.error(error)
  }
  private error(s: string) {
    $('dError').textContent = s
    $('dError').hidden = false
    $('dError').scrollIntoView({ block: 'nearest' })
  }
  private working(label: string) {
    this.close()
    const task = (this.task = new AbortController())
    $('surface').setAttribute('aria-busy', 'true')
    $('surfaceBody').innerHTML =
      `<div class="reviewState"><progress id="fProgress" max="100" value="0" aria-label="部件定位进度"></progress><span>${label}</span><button id="fCancel">取消</button></div>`
    $('fCancel').onclick = () => this.edit()
    return task.signal
  }
  private async learn(sample = false) {
    let initial
    try {
      initial = sample
        ? {
            box: { left: 347, top: 345, right: 383, bottom: 381 },
            channel: 'image' as const,
            spread: false,
          }
        : this.capture!.read()
    } catch (e) {
      this.error(message(e))
      return
    }
    const { ws } = this
    const { box, channel, spread } = initial
    this.origin = box
    this.channel = channel
    this.spread = spread
    const signal = this.working('正在提取模板')
    try {
      const model = await ws.client.call(
        'learnFeature',
        { box, channel, spread, settings: ws.settings },
        signal,
      )
      if (signal.aborted) return
      this.draft = {
        model,
        channel,
        spread,
        local: false,
        box: suggestArea(ws, box),
        radius: 0,
        similarity: 80,
        expected: null,
        shift: null,
      }
      if (sample)
        Object.assign(this.draft, { similarity: 66, expected: 2, height: { low: null, high: null } })
      this.edit()
    } catch (e) {
      if (!signal.aborted && !aborted(e)) this.edit(message(e))
    }
  }
  private async run(focus = false) {
    const { ws } = this
    let spec: FeatureSpec
    try {
      spec = this.draft = this.selection()
    } catch (e) {
      this.error(message(e))
      return
    }
    const job = structuredClone({ spec, settings: ws.settings, scale: ws.ruler.scaleValues })
    const signal = this.working('正在查找部件')
    try {
      const result = await ws.client.call('locateFeatures', job, signal, n => {
        if (!signal.aborted) $<HTMLProgressElement>('fProgress').value = n
      })
      if (!signal.aborted) this.report(job, result, focus)
    } catch (e) {
      if (!signal.aborted && !aborted(e)) this.edit(message(e))
    }
  }
  export() {
    if (this.done)
      download(featureCSV(this.ws.ds, this.done.job, this.done.result), this.ws.baseName + '-parts.csv')
  }
  private report(job: FeatureJob, r: PartsFound, focus: boolean) {
    this.close()
    this.done = { job, result: r }
    const { ws } = this
    const grid = ws.grid!,
      { spec: s, items } = r
    const unit = heightUnit(job.scale)
    const style = r.status === 'review' ? 'warn' : r.status
    const height = (v?: number) => (v === undefined ? '缺测' : fmt(v, 4) + ' ' + unit)
    const scores = r.ambiguous ? '另一个位置 ' + pct(r.alternate) : '最高相似度 ' + pct(r.best)
    const coverage =
      '实测 ' + pct(r.coverage) + (s.channel === 'height' && s.spread ? ' · 覆盖 ' + pct(r.spatial) : '')
    const detail = [
      [
        '模板',
        (s.channel === 'image' ? '灰度' : '高度') + ' · ' + s.model.width + ' × ' + s.model.height,
      ],
      ['最低相似度', s.similarity + '%'],
      ['可比位置', r.supported + ' / ' + r.positions],
      ['有纹理', String(r.textured)],
      ...(s.local
        ? [
            ['预定位置实测', pct(r.nominal)],
            ['搜索半径', s.radius + ' px'],
          ]
        : []),
      ...(s.spread ? [['高度采样', '隔列']] : []),
      ...(s.reverse ? [['模板方向', '反向扫描']] : []),
      ['保存内容', '含模板轮廓特征'],
    ]
    $('surfaceExport').hidden = false
    $('surfaceBody').innerHTML = `<div id="dReport">
   <div class="sTop">
    <div class="sSummary"><strong id="dVerdict" class="${style}">${r.title}</strong><span id="fCount">${items.length}${r.truncated ? '+' : ''} 处</span><button id="fEdit">${icon('tune')}调整</button></div>
    <div class="sHeadline"><span>${scores}</span><button id="fShowAll">查看范围</button></div>
    <div class="dCoverage">${coverage}</div>
    ${r.incomplete && r.status === 'over' ? '<small class="dWarning">存在未能核对的位置</small>' : ''}
   </div>
   <div id="dList">${items.map((p, i) => `<button data-spot="${i}"><span>行 ${p.line} · 列 ${p.col}</span>${p.issue ? `<small class="dWarning">${p.issue}</small>` : ''}<b>${pct(p.score)}</b></button>`).join('')}</div>
   <div id="dAt" hidden></div>
   <div class="sFoot"><button id="dSave" title="方案包含模板的归一化分区特征">保存模板方案</button><button id="dDetails">检测详情 ${icon('down')}</button></div>
   <dl id="dMore" hidden>${detail.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`
    $('surfaceBody').scrollTop = 0
    $('fEdit').onclick = () => this.edit()
    $('dSave').onclick = () => btn('savePlan').click()
    $('dDetails').onclick = () => {
      const el = $('dMore')
      el.hidden = !el.hidden
      if (!el.hidden) el.scrollIntoView({ block: 'nearest' })
    }
    grid.overlays.paint = (ctx, v) => {
      ctx.save()
      if (s.local) {
        ctx.setLineDash([5, 3])
        ctx.lineWidth = 1.5
        outline(ctx, v, s.box, '#ffd45c', 2)
        ctx.setLineDash([])
      }
      items.forEach((p, i) => {
        const selected = i === this.selected
        ctx.lineWidth = selected ? 5 : 3
        outline(ctx, v, p.box, 'rgba(4,23,27,.7)')
        ctx.lineWidth = selected ? 2.75 : 1.5
        outline(ctx, v, p.box, selected ? '#fff' : p.issue ? '#ff8053' : '#28e7bf')
      })
      ctx.restore()
    }
    const buttons = all('[data-spot]', $('dList'))
    const show = (i: number, zoom: boolean) => {
      this.selected = i
      const p = items[i],
        at = $('dAt')
      buttons.forEach((b, k) => pressed(b, i === k))
      at.hidden = !p
      if (p) {
        const pos = recordAt(ws.ds, p.line, s.channel === 'height' ? job.settings.offset : 0)
        at.innerHTML = `<strong>帧 ${pos.frame} · 行 ${pos.row}</strong><span>列 ${p.col}</span>
        ${p.distance !== undefined ? `<span>Δ 列 ${description(p.dx!)} · 行 ${description(p.dy!)}</span><span>${fmt(p.distance, 3)} px</span>` : ''}
        ${p.gapLines !== undefined ? `<span>距前一处</span><span>${p.gapLines} 行${job.scale.pitch ? ' · ' + fmt(job.scale.pitch * p.gapLines, 4) + ' mm' : ''}</span>` : ''}
        ${s.height ? `<span>中心高差</span><span>${height(p.height)}</span><span>高度实测 ${pct(p.coverage)}</span><span>${s.spread ? '覆盖 ' + pct(p.spatial) : ''}</span>` : ''}`
      }
      if (zoom) {
        const b = p?.box ?? r.box
        grid.view.frameArea(b, p ? 0.49 : 0.88, 14)
        if (p) grid.go(p.line, p.col, false)
      }
      grid.refresh()
    }
    for (const [i, b] of buttons.entries()) b.onclick = () => show(i, true)
    $('fShowAll').onclick = () => show(-1, true)
    const problem = items.findIndex(p => p.issue)
    if (s.local || focus) show(problem >= 0 ? problem : items.length ? 0 : -1, true)
    else show(-1, true)
  }
}

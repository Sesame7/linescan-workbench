import {
  defaultTiming,
  checkTiming,
  embeddedTiming,
  periodUnit,
  type Timing,
  type TimingSpec,
} from './timing.ts'
import { message } from './model.ts'
import { aborted } from './client.ts'
import { $, all, btn, comma, download, esc, fmt, input, pressed } from './ui.ts'
import { numeric, select, field } from './box-fields.ts'
import type { Workspace } from './workspace.ts'
import { spark } from './spark.ts'
import { showSampling } from './motion-ui.ts'
import type { Scale } from './scale.ts'
import type { Sampling } from './motion.ts'

const value = (v: number | null) => (v === null ? '—' : fmt(v, 6))
export class TimingView {
  private ws: Workspace
  private file?: File
  private spec = defaultTiming()
  private axisDraft?: Scale
  private task?: AbortController
  private result?: Timing
  active = false
  constructor(ws: Workspace) {
    this.ws = ws
    if (!ws.ds.timing) this.spec.native = embeddedTiming(ws.ds)
  }
  get canSave() {
    return this.active && !this.task
  }
  get caption() {
    const r = this.result
    if (!r) return
    return [
      '采集时序',
      r.records + ' 条记录',
      r.bad + ' 条异常',
      r.missing + ' 行缺记录',
      r.interval && value(r.interval) + ' ' + r.axis,
      r.idle && '编码器恒为 0',
      r.pitch && value(r.pitch) + ' mm/行',
      r.measured && '实测点云 ' + comma(r.measured.points) + ' 点',
      r.sampled && '等距取样 ' + comma(r.sampled.rows) + ' 行',
    ]
      .filter(Boolean)
      .join('   ')
  }
  download() {
    if (this.result?.csv) download(this.result.csv, this.ws.baseName + '-timing.csv')
  }
  close() {
    if (!this.active) return
    if (!this.result && !this.task)
      try {
        this.spec = this.selection()
      } catch {}
    this.active = false
    this.stop()
  }
  cancel() {
    if (!this.task) return false
    this.recover()
    return true
  }
  private recover(reason?: string) {
    const prev = this.result,
      retry = this.spec.sampling
    if (prev && retry) {
      this.stop()
      this.report(prev, retry, this.axisDraft)
    } else this.edit()
    if (reason) this.error(reason)
  }
  private stop() {
    this.task?.abort()
    this.task = undefined
    this.result = undefined
    $('syncExport').hidden = true
    $('sync').setAttribute('aria-busy', 'false')
    this.ws.grid!.setTool('none')
  }
  open(spec?: TimingSpec, run = false, locate?: number) {
    if (spec) {
      this.spec = spec
      this.file = undefined
    }
    this.active = true
    this.edit()
    if (run) void this.run(locate, spec)
  }
  selection(): TimingSpec {
    if (this.task || this.result) return this.spec
    const optional = (id: string) => {
      const el = input(id)
      return el.value === '' && !el.validity.badInput ? null : el.valueAsNumber
    }
    return checkTiming({
      native: this.spec.native,
      require: this.spec.require,
      interval: optional('tInterval'),
      pulses: optional('tPulses'),
      scale: optional('tScale'),
      direction: Number(select('tSign').value) as TimingSpec['direction'],
      tolerance: input('tTolerance').valueAsNumber,
    })
  }
  private edit() {
    this.stop()
    const q = this.spec
    const embedded = this.ws.ds.raw?.fields
      ? 'RAW 行记录'
      : this.ws.ds.embedded?.us
        ? '采集记录内置时序'
        : 'Profile 内置时序'
    const path = q.native
      ? embedded
      : (this.ws.ds.timing?.split('/').pop() ?? (this.file && this.ws.ds.embedded ? embedded : ''))
    $('syncBody').innerHTML = `<form id="syncForm">
       <div class="sBlock"><input id="tFile" type="file" accept=".csv,.tsv,.txt" hidden>
        <div class="sActions"><button type="button" id="tPick">${this.file || path ? '更换时序文件' : '打开时序 CSV'}</button>
          ${path ? `<button type="button" id="tRevert" ${this.file ? '' : 'hidden'}>还原</button>` : ''}</div>
        <div class="sStats" id="tName">${esc(this.file?.name ?? path ?? '')}</div>
       </div>
       <div class="sBlock">
         <div class="sChecks">
           <label><span id="tUnits">周期（${periodUnit(q)}）</span>${numeric('tInterval', '标称周期', q.interval, 'placeholder="自动"')}</label>
           <label>脉冲/行${numeric('tPulses', '每行脉冲', q.pulses, 'placeholder="自动"')}</label>
           <label>允许偏差（%）${numeric('tTolerance', '允许偏差比例', q.tolerance)}</label>
           <label>毫米/脉冲${numeric('tScale', '每脉冲毫米数', q.scale, 'placeholder="未标定"')}</label>
         </div>
         ${field('计数方向', '<select id="tSign"><option value="0">自动</option><option value="1">递增</option><option value="-1">递减</option></select>')}
         <details id="tFormat"><summary>时序格式</summary><p>UTF-8，line 从 0 起算。时间列用 timestamp_us，encoder 为累计脉冲。两列至少保留一列。</p>
         <button type="button" id="tTemplate">下载格式示例</button></details>
       </div>
       <p class="danger" id="tError" hidden></p>
       <div class="sButtons"><button id="tSave" type="button">保存方案</button><button class="solid" id="tRun">检查时序</button></div>
    </form>`
    select('tSign').value = String(q.direction)
    $('tSave').onclick = () => $('savePlan').click()
    $('tTemplate').onclick = () =>
      download(
        new Blob(['line,timestamp_us,encoder\r\n0,0,0\r\n1,200,5\r\n2,400,10\r\n'], {
          type: 'text/csv',
        }),
        'example.timing.csv',
      )
    $('tPick').onclick = () => $('tFile').click()
    const choose = (f?: File) => {
      this.file = f
      const native = !f && !this.ws.ds.timing ? embeddedTiming(this.ws.ds) : undefined
      if (native !== this.spec.native) input('tInterval').value = ''
      this.spec.native = native
      $('tUnits').textContent = '周期（' + periodUnit(this.spec) + '）'
      this.spec.require = 'auto'
      $('tName').textContent = f?.name ?? path ?? ''
      $('tPick').textContent = '更换时序文件'
      $('tError').hidden = true
      if ($('tRevert')) $('tRevert').hidden = !f
    }
    if ($('tRevert')) $('tRevert').onclick = () => choose()
    input('tFile').onchange = () => {
      const f = input('tFile').files?.[0]
      if (!f) return
      input('tFile').value = ''
      choose(f)
    }
    $('syncForm').onsubmit = e => {
      e.preventDefault()
      void this.run()
    }
  }
  private error(s: string) {
    const el = $('tSampleError') ?? $('tError')
    el.textContent = s
    el.hidden = false
  }
  private async run(locate?: number, approved?: TimingSpec, scale?: Scale) {
    if (!this.file && !this.ws.ds.timing && !this.spec.native) {
      this.error('请打开时序文件')
      return
    }
    try {
      this.spec = approved ? checkTiming(approved, this.ws.ds) : this.selection()
    } catch (e) {
      this.error(message(e))
      return
    }
    this.axisDraft = scale
    const task = (this.task = new AbortController())
    $('sync').setAttribute('aria-busy', 'true')
    $('syncExport').hidden = true
    $('syncBody').innerHTML =
      `<div class="reviewState"><progress id="tProgress" aria-label="时序进度" max="100" value="0"></progress><span>${this.spec.sampling?.kind === 'ply' ? '正在生成实测点云' : this.spec.sampling ? '正在生成等距图' : '正在检查时序'}</span><button id="tCancel">取消</button></div>`
    $('tCancel').onclick = () => this.cancel()
    try {
      const r = await this.ws.client.call(
        'timing',
        {
          spec: this.spec,
          file: this.file,
          source: { settings: this.ws.settings, scale: scale ?? this.ws.ruler.scaleValues },
          bytes: 192 * 1024 * 1024,
        },
        task.signal,
        n => {
          $<HTMLProgressElement>('tProgress').value = n
        },
      )
      if (task.signal.aborted) return
      this.task = undefined
      if (scale && r.measured) this.ws.ruler.setScale(scale)
      this.report(r)
      if (locate !== undefined) {
        const hit = all('[data-stamp]', $('syncBody'))[r.issues.findIndex(v => v.start === locate)]
        if (hit) hit.click()
        else if (this.ws.grid) {
          this.ws.grid.overlays.line = locate
          this.ws.grid.go(locate)
        }
      }
    } catch (e) {
      if (aborted(e) || task.signal.aborted) return
      this.recover(message(e))
    }
  }
  private report(r: Timing, retry?: Sampling, scale?: Scale) {
    this.result = r
    this.spec = r.spec
    $('syncExport').hidden = !r.csv
    $('sync').setAttribute('aria-busy', 'false')
    const stats = (name: string, v: number | null) => `<div>${name}<b>${value(v)}</b></div>`
    const applied = r.pitch && this.ws.ruler.scaleValues.pitch === r.pitch
    const values = r.ranges.flatMap(v => v ?? [])
    const min = Math.min(...values),
      max = Math.max(...values)
    const plot =
      min < max
        ? `<div class="tPlot"><span>${value(min)} – ${value(max)} ${r.axis}</span>${spark({ min, max, trend: r.ranges })}</div>`
        : ''
    const rows = r.issues
      .map(
        (v, i) =>
          `<button data-stamp="${i}"><span>${v.start}${v.start === v.end ? '' : ' – ' + v.end}</span><span>${esc(v.why)}</span><small>${v.period === null ? '' : value(v.period) + ' ' + r.axis}${v.distance === null ? '' : '　' + v.distance + ' 脉冲'}</small></button>`,
      )
      .join('')
    $('syncBody').innerHTML = `<div id="syncForm">
      <div class="sHeadline"><span class="${r.bad || r.missing ? 'cOver' : ''}">${r.bad || r.missing ? '异常' : r.idle ? '需复核' : '正常'}</span><small>${comma(r.records)} 条记录${r.skipped ? ' · 范围外 ' + comma(r.skipped) : ''}</small></div>
      <div class="sStats">${stats('异常记录', r.bad)}${stats('缺记录行', r.missing)}${r.clock ? stats('周期 ' + r.axis, r.interval) : stats('每行脉冲', r.pulses)}</div>
      ${r.idle ? '<p class="dWarning">编码器恒为 0，无法推算行距和速度</p>' : r.encoder ? `<div class="sStats">${r.clock ? stats('脉冲/行', r.pulses) : stats('记录行', r.records)}${stats(r.uniform ? '行距 mm' : '中位行距 mm', r.pitch)}${r.spec.native === true || !r.clock ? stats('计数方向', r.sign) : stats('速度 mm/s', r.speed)}</div>` : ''}
      ${plot}
      ${!r.idle && typeof r.travel === 'string' ? `<p class="dWarning">${esc(r.travel)}，不能按行程重建</p>` : r.uniform ? `<button id="tApply" ${applied ? 'disabled' : ''}>${applied ? '行距已一致' : '应用行距 ' + value(r.pitch) + ' mm'}</button>` : r.pitch && !r.sampled && !r.measured ? '<p class="dWarning">步距不稳定，行距仅供参考</p>' : ''}
      <div id="tSampling"></div>
      ${this.file ? '<p class="dWarning">复跑方案将读取与数据组同名的时序文件</p>' : ''}
      <div class="sActions"><button id="tSave">保存方案</button><button id="tEdit">调整参数</button></div>
      <div id="tList">${rows}</div>${r.omitted ? `<p class="dWarning">另有 ${r.omitted} 段，详见 CSV</p>` : ''}
    </div>`
    $('tEdit').onclick = () => this.edit()
    showSampling(
      this.ws,
      r,
      (sampling, basis) => void this.run(undefined, { ...r.spec, sampling }, basis),
      () =>
        this.report(
          { ...r, spec: { ...r.spec, sampling: undefined }, sampled: undefined, measured: undefined },
          r.spec.sampling,
        ),
      retry,
      scale,
    )
    $('tSave').onclick = () => $('savePlan').click()
    if ($('tApply'))
      $('tApply').onclick = () => {
        const ruler = this.ws.ruler
        ruler.setScale({ ...ruler.scaleValues, pitch: r.pitch! })
        btn('tApply').disabled = true
        btn('tApply').textContent = '行距已应用'
      }
    const buttons = all('[data-stamp]', $('syncBody'))
    buttons.forEach(
      (el, i) =>
        (el.onclick = () => {
          for (const b of buttons) pressed(b, b === el)
          const grid = this.ws.grid!,
            item = r.issues[i]
          grid.overlays.line = item.start
          grid.go(item.start)
        }),
    )
  }
}

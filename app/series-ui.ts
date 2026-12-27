import { acquired, sourceLabel } from './provenance.ts'
import { $, all, btn, canvas, comma, download, fmt, icon, input, pressed, toast, esc } from './ui.ts'
import { check, clamp, lineCount, message, recordAt, type Options } from './model.ts'
import { edgeGuides, teach, tracker } from './locate.ts'
import { aborted } from './client.ts'
import { closeDrawer, closeMenu, onDrawer } from './shell.ts'
import { calibrate } from './calibrate.ts'
import { guidesFor, sectionMeasure } from './profile-tools.ts'
import { seamProfile } from './seam.ts'
import { jointProfile } from './joint.ts'
import { teachContour, comparator } from './contour.ts'
import type { Workspace } from './workspace.ts'
import type { Scale } from './scale.ts'
import {
  grade,
  contourColumn,
  seriesLocation,
  usesFlanks,
  levelLabel,
  profileInfo,
  interval,
  stateLabel,
  contourDelta,
  why,
  INVALID,
  HIGH,
  BRIEF_HIGH,
  MAX_LINES,
  seriesTools,
  type Grade,
  type Series,
  type SweepJob,
  type SweepSpec,
} from './series.ts'
import { defaultRule, demoSelection, seriesForm, adjustButton, type Selection } from './series-form.ts'
import { drawSeries, seriesOverlay, tone } from './series-plot.ts'
import { seriesCSV } from './series-output.ts'
import { stripWidth } from './strip.ts'

function key(opts: Options, scale: Scale, spec: SweepSpec) {
  const { pitch, step, floor, ceiling, missing, offset } = opts
  const { tool, channel, pins, start, end } = spec
  return JSON.stringify([
    pitch,
    step,
    floor,
    ceiling,
    missing,
    offset,
    scale,
    channel,
    tool,
    pins,
    start,
    end,
    spec.tracking,
    spec.edges,
    spec.seam,
    spec.contour,
  ])
}
interface Completed {
  job: SweepJob
  series: Series
  grade: Grade
}
const pageSize = 24
export class SeriesPanel {
  private ws: Workspace
  active = false
  private task?: AbortController
  private form?: ReturnType<typeof seriesForm>
  private plot?: ReturnType<typeof drawSeries>
  private draft?: Selection
  private last?: Completed
  private line = 0
  private tab: 'events' | 'gaps' | 'shorts' = 'events'
  private runningKey?: string
  private page = 0
  private get measure() {
    return this.ws.measure!
  }
  private get grid() {
    return this.ws.grid!
  }
  private get scale() {
    return this.ws.ruler.scaleValues
  }
  get available() {
    return !!this.ws.grid && !['cloud', 'passes'].includes(this.ws.mode) && lineCount(this.ws.ds) > 1
  }
  get print() {
    if (!this.active || !this.last || !this.plot) return
    this.position(this.line)
    const { series, grade } = this.last
    return {
      series,
      spec: series.spec,
      grade,
      line: this.line,
      trend: canvas('sTrend'),
      status: $('sStatus').textContent,
    }
  }
  constructor(ws: Workspace) {
    this.ws = ws
    const click = (id: string, f: () => void) =>
      $(id).addEventListener('click', f, { signal: ws.signal })
    click('seriesOpen', () => this.toggle())
    click('seriesClose', () => this.close())
    click('seriesScale', () => this.calibrate())
    click('seriesExport', () => void this.export())
    ws.signal.addEventListener(
      'abort',
      () => {
        this.close()
        this.last = undefined
      },
      { once: true },
    )
  }
  toggle() {
    if (this.active) this.close()
    else this.open()
  }
  escape() {
    if (this.task) this.cancel()
    else this.close()
  }
  close() {
    if (!this.active) return
    if (onDrawer(btn('seriesScale'))) closeDrawer()
    this.stop()
    this.active = false
    this.measure.chart.annotate()
    this.grid.overlays.paint = undefined
    this.grid.refresh()
    $('workspace').classList.remove('sweeping')
    $('series').hidden = true
    $('seriesBody').replaceChildren()
    $('seriesOpen').hidden = !this.available
    if ($('source')) $('source').hidden = false
  }
  private stop() {
    this.task?.abort()
    this.task = undefined
    this.runningKey = undefined
    this.plot?.close()
    this.plot = undefined
    this.form = undefined
    this.measure.chart.pick = undefined
    $('series').setAttribute('aria-busy', 'false')
    $('seriesExport').hidden = $('seriesScale').hidden = true
  }
  selection(): Selection {
    if (this.form) return this.form.read()
    if (!this.draft) throw new Error('请先设置连续测量')
    return structuredClone(this.draft)
  }
  private get demo() {
    const { column, pitch, z } = this.scale
    return (
      !!this.ws.ds.reference && this.ws.mode !== 'image' && column === 0.1 && pitch === 0.1 && z === 0.1
    )
  }
  open(choice?: Selection, run = false, locate?: number) {
    if (!this.available) return
    closeDrawer()
    closeMenu()
    const { ds, ruler } = this.ws,
      measure = this.measure,
      grid = this.grid
    const channel = measure.active ? measure.source : grid.channel
    const mark = ruler.profileSelection
    const box = measure.tool === 'region' ? grid.overlays.box : undefined
    const current = grid.overlays.line
    if (!choice && !box && !mark && this.draft && this.draft.spec.channel === channel)
      choice = this.draft
    if (!choice) {
      const lines = lineCount(ds),
        area = box ?? grid.view.area
      const { left, right, top, bottom } = area
      const visible = !!box || lines > MAX_LINES
      const spec: SweepSpec = {
        channel,
        tool: mark?.tool ?? 'band',
        pins: mark?.pins ?? [left, right - 1],
        start: visible ? top : 0,
        end: visible ? bottom : lines,
      }
      choice =
        ds.strip &&
        !box &&
        !mark &&
        !measure.active &&
        this.ws.mode !== 'height' &&
        this.scale.column === 0.1
          ? stripWidth()
          : this.demo && !box && !mark && channel === 'height'
            ? demoSelection(false)
            : { spec, rule: defaultRule(ds, spec, this.scale) }
    }
    this.close()
    ruler.close()
    measure.show('section')
    this.active = true
    this.draft = structuredClone(choice)
    $('seriesOpen').hidden = true
    $('workspace').classList.add('sweeping')
    $('series').hidden = false
    measure.useSource(choice.spec.channel)
    const { start, end } = choice.spec
    const line = locate ?? current ?? grid.overlays.line ?? 0
    const target = line >= start && line < end ? line : Math.floor((start + end) / 2)
    this.go(target, locate !== undefined)
    if (run) void this.run()
    else this.edit(this.draft)
  }
  resetScale() {
    this.draft = undefined
    this.last = undefined
  }
  refresh() {
    const expired = this.last && !this.cached(this.last.job.spec)
    if (expired) this.last = undefined
    if (!this.active || !this.draft) return
    if (this.runningKey === key(this.ws.settings, this.scale, this.draft.spec)) return
    if (expired || this.runningKey || (!this.last && !this.form)) {
      this.edit(this.draft)
      this.form?.error('数据参数已更改，请重新测量')
    } else this.mark(this.draft.spec, this.form ? undefined : this.last?.grade)
  }
  private cached(spec: SweepSpec) {
    const job = this.last?.job
    return !!job && key(job.settings, job.scale, job.spec) === key(this.ws.settings, this.scale, spec)
  }
  private job(spec: SweepSpec): SweepJob {
    return structuredClone({ spec, scale: this.scale, settings: this.ws.settings })
  }
  private calibrate() {
    const s = this.draft!
    const { numeric, measured } = profileInfo(this.ws.ds, s.spec.channel)
    const keys: (keyof Scale)[] = [
      measured ? 'x' : 'column',
      ...(numeric ? ['z' as const] : []),
      'pitch',
    ]
    calibrate(
      this.ws,
      keys,
      scale => {
        this.ws.ruler.setScale(scale)
        this.last = undefined
        const rule = defaultRule(this.ws.ds, s.spec, scale)
        this.edit({
          spec: s.spec,
          rule: { ...rule, consecutive: s.rule.consecutive, minValid: s.rule.minValid },
        })
      },
      btn('seriesScale'),
    )
  }
  private edit(choice: Selection) {
    this.stop()
    this.draft = choice
    if (this.measure.source !== choice.spec.channel) this.measure.useSource(choice.spec.channel)
    $('seriesScale').hidden = false
    this.form = seriesForm(this.ws.ds, this.scale, choice, this.ws.mode === 'compare', this.demo, {
      run: () => void this.run(),
      demo: straight => {
        this.edit(demoSelection(straight))
        this.go(768)
      },
      source: channel => this.measure.useSource(channel),
      save: () => $('savePlan').click(),
      reference: pins => {
        const s = this.measure.sectionData
        check(s && s.channel === 'height' && s.line === this.line, '请先定位到一条有效的高度剖面')
        return teachContour(s, pins)
      },
      median: async box => {
        this.task?.abort()
        const token = (this.task = new AbortController())
        try {
          return await this.ws.client.call(
            'contourReference',
            { box, settings: this.ws.settings },
            token.signal,
          )
        } finally {
          if (this.task === token) this.task = undefined
        }
      },
      teach: (pins, channel) => {
        const s = this.measure.sectionData
        check(s && s.channel === channel && s.line === this.line, '请先定位到一条有效剖面')
        return teach(s, pins)
      },
      back: this.last
        ? () => {
            if (this.last && this.cached(this.last.job.spec)) this.show(this.last)
          }
        : undefined,
      changed: next => {
        this.draft = next
        const { measured, numeric } = profileInfo(this.ws.ds, next.spec.channel)
        $('seriesScale').textContent =
          (measured ? this.scale.x : this.scale.column) && (!numeric || this.scale.z)
            ? '标定 · mm'
            : '标定'
        $('sStart').textContent = this.cached(next.spec) ? '更新判定' : '开始测量'
        this.mark(next.spec)
      },
    })
    this.measure.chart.pick = this.form.pick
    $('seriesBody').scrollTop = 0
  }
  private mark(spec: SweepSpec, g?: Grade) {
    this.grid.overlays.paint = seriesOverlay(spec, g, g ? this.last?.series : undefined)
    this.grid.refresh()
    this.annotate()
  }
  annotate() {
    if (!this.active || !this.draft) return
    const s = this.measure.sectionData,
      { tool, pins: base, channel, edges, tracking, seam, contour } = this.draft.spec
    if (!s || s.channel !== channel) return
    let pins = base
    if (tracking) {
      const left = Math.min(...base)
      const match = tracker(tracking, Math.max(...base) - left + 1)(s, left)
      if (match.issue) {
        this.measure.chart.annotate(guidesFor(base), true)
        return
      }
      pins = base.map(v => v + match.offset)
    }
    let guides = guidesFor(pins)
    if (tool === 'contour') {
      if (contour)
        try {
          const left = Math.min(...base)
          const compare = comparator(contour, !!s.x, this.scale, Math.max(...base) - left + 1)
          guides = compare(s, Math.min(...pins), left, true).guides!
        } catch {
          /* Keep the measurement band on a row with no comparable data. */
        }
    } else if (tool !== 'band') {
      const { numeric, name } = profileInfo(this.ws.ds, channel)
      try {
        guides =
          tool === 'edges'
            ? edgeGuides(s, pins, edges!)
            : usesFlanks(tool)
              ? (tool === 'joint' ? jointProfile : seamProfile)(s, pins, seam!, this.scale, 0, true)
                  .guides!
              : sectionMeasure(tool, s, pins, this.scale, name, numeric, this.ws.settings.step).guides
      } catch {
        /* Show the requested columns even on an unusable line. */
      }
    }
    this.measure.chart.annotate({ ...guides, pins }, !!tracking)
  }
  private cancel() {
    if (!this.task) return
    if (this.plot && this.last) this.show(this.last)
    else this.edit(this.draft!)
  }
  private async run() {
    let next: Selection
    try {
      next = this.selection()
    } catch (e) {
      this.form?.error(message(e))
      return
    }
    this.draft = next
    const { spec, rule } = next
    if (this.last && this.cached(spec)) {
      this.show({ ...this.last, grade: grade(this.last.series, rule) })
      return
    }
    this.stop()
    const job = this.job(spec)
    this.runningKey = key(job.settings, job.scale, spec)
    const token = (this.task = new AbortController())
    $('series').setAttribute('aria-busy', 'true')
    $('seriesBody').innerHTML =
      `<div class="reviewState"><progress id="sProgress" value="0" max="${spec.end - spec.start}" aria-label="连续测量进度"></progress><span id="sDone">读取原始剖面</span><button id="sCancel">取消</button></div>`
    $('sCancel').onclick = () => this.cancel()
    try {
      const series = await this.ws.client.call('sweep', job, token.signal, (n, total) => {
        $<HTMLProgressElement>('sProgress').value = n
        $('sDone').textContent = comma(n) + ' / ' + comma(total) + ' 行'
      })
      if (token.signal.aborted) return
      this.show({ job, series, grade: grade(series, rule) })
    } catch (e) {
      if (token.signal.aborted || aborted(e)) return
      this.edit(next)
      this.form?.error(message(e))
    }
  }
  private go(line: number, zoom = false) {
    const { pins } = this.draft!.spec
    const low = Math.min(...pins),
      high = Math.max(...pins)
    const v = this.grid.view
    if (zoom)
      v.scale = Math.max(
        v.scale,
        Math.min(2.4, v.across / Math.max(12, (high - low + 1) * 1.4), v.along / 120),
      )
    const at =
      !this.form && this.last
        ? seriesLocation(this.last.series, line - this.last.series.spec.start, this.last.grade.field.id)
            .col
        : Math.floor((low + high) / 2)
    this.grid.go(line, at, false)
  }
  position(line: number) {
    if (!this.active) return
    this.line = line
    if (!this.plot) return
    this.plot.cursor(line)
    this.readout(line)
    const k = line - this.last!.series.spec.start
    for (const b of all('[data-interval]', $('sList')))
      pressed(b, k >= Number(b.dataset.interval) && k < Number(b.dataset.end))
  }
  private readout(line: number) {
    const { series: s, grade: g } = this.last!
    const i = line - s.spec.start
    const loc = recordAt(this.ws.ds, line, s.spec.channel === 'height' ? this.ws.settings.offset : 0)
    const source = this.ws.ds.cut
      ? acquired(this.ws.ds.cut, line, s.spec.channel === 'height' ? this.ws.settings.offset : undefined)
      : undefined
    const where = this.ws.ds.cut
      ? sourceLabel(source)
      : this.ws.ds.streamLines || this.ws.ds.frames === 1
        ? ''
        : '帧 ' + loc.frame + ' · 行 ' + loc.row
    const outside = i < 0 || i >= g.count
    const status = outside ? '范围外' : g.state[i] === INVALID ? why(s, g.rule, i) : stateLabel(g, i)
    const result = outside || g.state[i] === INVALID ? '—' : fmt(g.values[i], 5)
    $('sCurrent').textContent = result
    $('sCurrentUnit').textContent = result !== '—' && g.field.unit ? ' ' + g.field.unit : ''
    $('sStatus').textContent = status
    $('sStatus').style.color = outside || !g.state[i] ? '' : tone(g.state[i])
    const at = contourColumn(s, i, g.field.id)
    $('sLocation').textContent = [
      where,
      at !== undefined
        ? '列 ' + at + (g.field.id === 'peak' ? ' · Δ ' + fmt(contourDelta(s, i), 4) : '')
        : '',
    ]
      .filter(Boolean)
      .join(' · ')
    if (this.ws.inspectSource) {
      $('sLocation').hidden = !source
      $('sLocation').onclick = source ? () => this.ws.inspectSource?.(source) : null
    }
    $('sValid').textContent = outside ? '' : '有效 ' + fmt(s.coverage[i], 1) + '%'
    if (!$('sMore').hidden) {
      for (const el of all('[data-reading]', $('sMore'))) {
        const k = Number(el.dataset.reading),
          v = s.values[k][i]
        el.textContent =
          outside || !Number.isFinite(v) || s.failure[i] ? '—' : fmt(v, 5) + ' ' + s.fields[k].unit
      }
    }
    if ($('sMatch')) {
      const dx = s.offsets?.[i],
        score = s.matches?.[i]
      $('sMatch').textContent =
        outside || score === undefined || !Number.isFinite(score)
          ? ''
          : (Number.isFinite(dx) ? '偏移 ' + dx + ' 列   ·   ' : '') +
            '匹配 ' +
            fmt(100 * score, 1) +
            '%'
      $('sMatch').hidden = !$('sMatch').textContent
    }
    input('sLine').value = String(line)
  }
  private show(done: Completed) {
    this.stop()
    this.last = done
    const { series: s, grade: g } = done
    const { spec } = s,
      { rule, field } = g
    this.draft = { spec, rule }
    const zone = g.fit?.zone
    if (this.measure.source !== spec.channel) this.measure.useSource(spec.channel)
    if (this.line < spec.start || this.line >= spec.end) this.go(Math.floor((spec.start + spec.end) / 2))
    this.page = 0
    this.tab = g.events.length
      ? 'events'
      : g.gaps.length
        ? 'gaps'
        : g.shorts.length
          ? 'shorts'
          : 'events'
    const limits = g.limited
      ? zone
        ? '带宽 ≤ ' + fmt(rule.high! * 2, 6)
        : rule.low === null
          ? '≤ ' + rule.high
          : rule.high === null
            ? '≥ ' + rule.low
            : rule.low + ' – ' + rule.high
      : ''
    const description = [
      seriesTools[spec.tool].toLowerCase().split(' / ').includes(field.name.toLowerCase())
        ? ''
        : seriesTools[spec.tool],
      limits,
      rule.consecutive > 1 && g.limited ? '连续 ' + rule.consecutive + ' 行' : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const verdict = g.over ? 'over' : g.invalid || g.brief ? 'warn' : g.limited ? 'ok' : ''
    $('seriesExport').hidden = false
    const body = $('seriesBody')
    body.innerHTML = `<div id="sReport">
    <div class="sTop">
      <div class="sSummary"><strong class="${verdict}" id="sVerdict">${g.verdict}</strong><span>${comma(g.count)} 行</span>${adjustButton()}</div>
      <div class="sHeadline"><span>${field.name}${field.unit ? ' · ' + field.unit : ''}</span><small>${esc(description)}</small></div>
      <canvas id="sTrend" tabindex="0" aria-label="逐行趋势，左右方向键定位"></canvas>
      <div id="sAt">
        <span>扫描行 <input type="number" min="0" max="${lineCount(this.ws.ds) - 1}" id="sLine" aria-label="定位扫描行"></span>
        <strong><span id="sCurrent"></span><small id="sCurrentUnit"></small></strong><span id="sStatus"></span>
        ${this.ws.inspectSource ? '<button id="sLocation" title="回查原始采集"></button>' : '<span id="sLocation"></span>'}<span id="sValid"></span>
        ${s.offsets ? '<span id="sMatch"></span>' : ''}
      </div>
      <div class="sStats">${[
        ['最小', g.min],
        g.fit ? [zone ? '直线度' : '残差峰谷', g.max - g.min] : ['均值', g.mean],
        ['最大', g.max],
      ]
        .map(([name, v], k) => {
          const index = k === 0 ? g.minimumAt : k === 2 ? g.maximumAt : -1
          const label = `${name}<b>${fmt(v as number, 4)}</b>`
          return index < 0
            ? `<div>${label}</div>`
            : `<button data-extreme="${spec.start + index}" title="扫描行 ${spec.start + index}">${label}</button>`
        })
        .join('')}</div>
    </div>
    <div class="sTabs" ${!g.over && !g.invalid && !g.brief ? 'hidden' : ''}>
      <button id="sOver" ${!g.over ? 'disabled' : ''}>超限 <b>${comma(g.over)} 行</b></button>
      <button id="sShort" class="sBrief" title="未达到连续行数的偏差" ${g.brief ? '' : 'hidden'}>短段 <b>${comma(g.brief)} 行</b></button>
      <button id="sGaps" ${!g.invalid ? 'disabled' : ''}>无法测量 <b>${comma(g.invalid)} 行</b></button>
    </div>
    <div id="sList"></div>
    <div class="sFoot"><button id="sSave">保存方案</button><button id="sDetails">测量详情 ${icon('down')}</button></div>
    <dl id="sMore" hidden></dl></div>`
    body.scrollTop = 0
    $('sSave').onclick = () => $('savePlan').click()
    for (const el of all('[data-extreme]', body)) el.onclick = () => this.go(Number(el.dataset.extreme))
    $('sEdit').onclick = () => this.edit(structuredClone(this.draft!))
    const line = input('sLine')
    line.onchange = () => {
      const n = line.valueAsNumber
      if (Number.isInteger(n)) this.go(clamp(n, 0, lineCount(this.ws.ds) - 1))
      else this.position(this.line)
    }
    line.onkeydown = e => {
      if (e.key === 'Enter') line.blur()
    }
    $('sDetails').onclick = () => {
      const dl = $('sMore')
      dl.hidden = !dl.hidden
      if (dl.hidden) return
      const details = [
        ['通道', spec.channel === 'image' ? '灰度' : this.ws.ds.paired ? 'R / X' : '高度'],
        ...(spec.seam
          ? [
              [levelLabel(spec.tool), fmt(spec.seam.level, 6) + ' mm'],
              ['凸起方向', spec.seam.sign === 1 ? '数值增大' : '数值减小'],
            ]
          : []),
        ['扫描行', spec.start + ' – ' + (spec.end - 1)],
        ['列', spec.pins.join('、')],
        ['可测行', comma(g.valid)],
        ['最低有效率', rule.minValid + '%'],
        ['标准差', fmt(g.deviation, 5)],
        ...(zone
          ? [
              ['基准', '最小区域中线'],
              ['公差带宽', rule.high === null ? '不限' : fmt(2 * rule.high, 6) + ' mm'],
              ['中线倾角', fmt(zone.angle, 6) + '°'],
              ['支承边行', [zone.first, zone.last].map(i => spec.start + i).join('、')],
              ['接触行', [zone.lower, zone.upper].map(i => spec.start + i).join('、')],
            ]
          : g.fit
            ? [
                ['基准', '最小二乘直线'],
                ['起点拟合值', fmt(g.fit.intercept, 6)],
                ['每行变化', fmt(g.fit.slope, 7)],
                ['残差 RMS', fmt(Math.hypot(g.mean, g.deviation), 6)],
              ]
            : []),
        ...(g.limited
          ? [
              ['连续行数', String(rule.consecutive)],
              ['超限区间', comma(g.events.length)],
            ]
          : []),
      ]
      const readings = s.fields
        .map((f, k) =>
          f.id === field.id ? '' : `<dt>本行${esc(f.name)}</dt><dd data-reading="${k}"></dd>`,
        )
        .join('')
      dl.innerHTML = readings + details.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')
      this.readout(this.line)
      dl.scrollIntoView({ block: 'nearest' })
    }
    $('sOver').onclick = () => {
      this.tab = 'events'
      this.page = 0
      this.rows()
    }
    $('sGaps').onclick = () => {
      this.tab = 'gaps'
      this.page = 0
      this.rows()
    }
    $('sShort').onclick = () => {
      this.tab = 'shorts'
      this.page = 0
      this.rows()
    }
    this.plot = drawSeries(
      canvas('sTrend'),
      g,
      spec.start,
      this.line,
      line => this.go(line),
      n => {
        if (n == null) this.position(this.line)
        else this.readout(n)
      },
    )
    this.mark(spec, g)
    this.rows()
  }
  private rows() {
    const { series: s, grade: g } = this.last!
    const { start } = s.spec
    const gaps = this.tab === 'gaps'
    pressed($('sOver'), this.tab === 'events')
    pressed($('sShort'), this.tab === 'shorts')
    pressed($('sGaps'), gaps)
    const items = g[this.tab],
      a = this.page * pageSize
    const el = $('sList')
    el.hidden = !items.length
    el.innerHTML =
      items
        .slice(a, a + pageSize)
        .map(i => {
          const { end, worst, kind } = interval(s, g, i)
          const value = gaps
            ? why(s, g.rule, i)
            : g.field.id === 'peak' && s.extremeCols
              ? 'Δ ' + fmt(contourDelta(s, worst), 4)
              : `${kind === HIGH || kind === BRIEF_HIGH ? '↑' : '↓'} ${fmt(g.values[worst], 4)}`
          const range = end === i + 1 ? String(i + start) : `${i + start} – ${end + start - 1}`
          return `<button data-interval="${i}" data-end="${end}" data-go="${start + worst}" title="定位扫描行 ${start + worst}"><span>${range}</span><small>${comma(end - i)} 行</small><b style="color:${tone(kind)}">${esc(value)}</b></button>`
        })
        .join('') +
      (items.length > pageSize
        ? `<div class="sPages"><button id="sPrev" ${a ? '' : 'disabled'}>上一页</button><span>${this.page + 1} / ${Math.ceil(items.length / pageSize)}</span><button id="sNext" ${a + pageSize >= items.length ? 'disabled' : ''}>下一页</button></div>`
        : '')
    for (const b of all('[data-go]', el)) b.onclick = () => this.go(Number(b.dataset.go), true)
    if ($('sNext')) {
      $('sNext').onclick = () => {
        this.page++
        this.rows()
      }
      $('sPrev').onclick = () => {
        this.page--
        this.rows()
      }
    }
    el.scrollTop = 0
    this.position(this.line)
  }
  private async export() {
    if (!this.last || this.task || this.form) return
    const { job, series, grade: g } = this.last
    const token = (this.task = new AbortController())
    const b = btn('seriesExport')
    b.disabled = true
    try {
      const csv = await seriesCSV(this.ws.ds, job, series, g, () => {
        if (token.signal.aborted) throw new DOMException('已取消', 'AbortError')
      })
      if (!token.signal.aborted) download(csv, this.ws.baseName + '-' + g.field.id + '-series.csv')
    } catch (e) {
      if (!aborted(e)) toast(message(e))
    } finally {
      if (this.task === token) this.task = undefined
      b.disabled = false
    }
  }
}

import type { Workspace } from './workspace.ts'
import { Chart, axisOrder } from './chart.ts'
import { grille, BANDS, coverage, regionPosition, type Peaks, type Coverage } from './analysis.ts'
import {
  gradePattern,
  defaultPattern,
  presetFor,
  type PatternRule,
  type PatternSpec,
  type Pattern,
} from './pattern.ts'
import { editPattern } from './pattern-ui.ts'
import { regionCSV } from './region-output.ts'
import { hasGrilles } from './grille-suite.ts'
import {
  clamp,
  lineCount,
  recordAt,
  message,
  type Region,
  type Section,
  type Scalar,
  type Bounds,
} from './model.ts'
import { $, btn, input, fmt, comma, icon, pressed, download, toast } from './ui.ts'
import { aborted } from './client.ts'
import { pair, readout } from './grid.ts'
import { closeMenu } from './shell.ts'
import { location, nearest, pathCsv } from './transect.ts'
import { SectionPath, sourceColumn } from './section-path.ts'
import type { Location } from './model.ts'

export type Tool = 'section' | 'region' | 'none'
const ordinates = { gray: '灰度', range: 'R', z: 'Z', coverage: '有效率 (%)', mean: '均值' }
const number = (n: number | undefined) => (n !== undefined && Number.isFinite(n) ? String(n) : '')
export function sectionCSV(section: Section, ds: Workspace['ds'], lag: number) {
  const { line, x, values, valid, channel } = section
  const raw = ds.record ?? recordAt(ds, line, channel === 'height' ? lag : 0)
  const header = [
    'frame',
    'row',
    'column',
    ...(x ? ['x'] : []),
    ds.ordinate ?? (channel === 'height' ? (ds.paired ? 'range' : 'z') : 'gray'),
    'valid',
    'scan_line',
  ].join(',')
  const rows = [header]
  for (let i = 0; i < values.length; i++)
    rows.push(
      [
        raw.frame,
        raw.row,
        i,
        ...(x ? [number(x[i])] : []),
        number(values[i]),
        valid[i],
        ds.record?.scanLine ?? line,
      ].join(','),
    )
  return rows.join('\r\n') + '\r\n'
}
export { regionCSV } from './region-output.ts'
export class Measure {
  private ws: Workspace
  readonly chart: Chart
  readonly path: SectionPath
  get sectionData() {
    return this.content
  }
  tool: Tool = 'none'
  private content?: Section
  private region?: Region
  private peaks?: Peaks
  private work?: AbortController
  private timer = 0
  private channel: Scalar = 'height'
  get source() {
    return this.channel
  }
  useSource(channel: Scalar) {
    this.channel = channel
    this.controls()
    this.refresh()
  }
  private side: 'free' | 'left' | 'right' = 'free'
  private band = 5
  private showPeaks = false
  private rule?: PatternRule
  private pattern?: Pattern
  private needJump = false
  get patternSpec(): PatternSpec | undefined {
    const box = this.grid.overlays.box
    if (!box || this.tool !== 'region' || !this.showPeaks || this.byLine) return
    const sampleBand = this.side !== 'free'
    return {
      box,
      channel: this.channel,
      sampleBand,
      rule: this.rule ?? defaultPattern(sampleBand || this.ws.settings.scan),
    }
  }
  loadPattern(spec: PatternSpec, locate = false) {
    this.show('region')
    this.needJump = locate
    this.side = 'free'
    if (spec.sampleBand) {
      const preset = presetFor(this.ws.ds, spec.box)!
      this.side = preset.side
      this.band = preset.band
    }
    this.showPeaks = true
    this.rule = spec.rule
    this.channel = spec.channel
    const v = this.grid.view,
      b = spec.box
    v.line = (b.top + b.bottom) / 2
    v.col = (b.left + b.right) / 2
    v.zoomTo(Math.min(v.across / (b.right - b.left + 2), v.along / (b.bottom - b.top + 2)) * 0.87)
    this.controls()
    this.box(b, false)
  }
  private byLine = false
  private threshold = 90
  private quality?: Coverage
  get active() {
    return this.tool !== 'none'
  }
  get single() {
    return this.ws.ds.kind === 'profile'
  }
  get yName() {
    const { ordinate, paired } = this.ws.ds
    return ordinate ? ordinates[ordinate] : this.channel === 'image' ? '灰度' : paired ? 'R' : 'Z'
  }
  get ready() {
    return !!(this.content || this.region)
  }
  get grid() {
    return this.ws.grid!
  }
  constructor(ws: Workspace) {
    this.ws = ws
    const signal = ws.signal
    this.chart = new Chart(i => this.onChart(i), signal)
    this.path = new SectionPath(ws, () => {
      this.controls()
      this.refresh()
      this.grid.refresh()
    })
    $('togglePlot').addEventListener('click', () => this.toggle('section'), { signal })
    $('analyze').addEventListener('click', () => this.toggle('region'), { signal })
    $('plotClose').addEventListener('click', () => this.show('none'), { signal })
    for (const id of ['plotExport', 'saveSection'])
      $(id).addEventListener('click', () => this.save(), { signal })
    signal.addEventListener('abort', () => this.stop())
  }
  private stop() {
    this.work?.abort()
    window.clearTimeout(this.timer)
    this.chart.set()
    this.content = undefined
    if (this.ws.mode === 'cloud') this.ws.scene?.drawMeasures()
    this.region = undefined
    this.peaks = undefined
    this.pattern = undefined
    this.quality = undefined
    btn('plotExport').disabled = true
    $('plotError').hidden = true
    $('plotStats').textContent = ''
    this.grid.overlays.indications = undefined
    this.grid.overlays.ranges = undefined
    if ($('toLow')) $('toLow').hidden = true
    $('toGap')?.remove()
    this.grid.overlays.marker = undefined
  }
  mode() {
    const open = this.ws.mode !== 'cloud' && this.ws.mode !== 'passes'
    $('togglePlot').hidden = this.ws.mode === 'passes' || this.single
    $('analyze').hidden = !open || this.single
    if (this.single) this.show('section')
    else if (this.ws.mode === 'cloud' && this.tool === 'section') {
      this.channel = 'height'
      this.controls()
      this.refresh()
    } else if (!open) this.show('none')
    else if (this.active) {
      if (this.ws.mode === 'height') {
        this.side = 'free'
        this.showPeaks = false
      }
      this.channel = this.side === 'free' ? this.grid.channel : 'image'
      if (this.channel !== 'height') this.byLine = false
      if (this.channel === 'height') this.showPeaks = false
      this.controls()
      this.refresh()
    } else this.show('none')
  }
  toggle(tool: Tool) {
    if (!this.single) this.show(tool === this.tool ? 'none' : tool)
  }
  show(tool: Tool) {
    if (tool !== 'section') this.ws.unlink()
    if (this.ws.mode === 'cloud' && tool === 'section' && this.ws.process.active) this.ws.process.close()
    this.ws.surface?.close()
    this.ws.sync?.close()
    this.ws.series?.close()
    this.ws.process.clearTrace()
    if (tool !== 'none' && this.ws.review.active) this.ws.review.close()
    if (this.ws.ruler.active && (tool !== 'section' || !this.ws.ruler.profile)) this.ws.ruler.close()
    const grid = this.grid
    this.stop()
    this.tool = tool
    this.path.reset()
    this.rule = undefined
    this.needJump = false
    this.side = 'free'
    this.showPeaks = false
    this.byLine = false
    grid.setTool(tool)
    this.channel = this.single || this.ws.mode === 'cloud' ? 'height' : grid.channel
    $('graph').classList.toggle('full', this.single)
    $('graph').hidden = tool === 'none'
    $('plotClose').hidden = this.single
    pressed(btn('togglePlot'), tool === 'section')
    pressed(btn('analyze'), tool === 'region')
    if (tool === 'none') return
    this.controls()
    if (tool === 'section') {
      const { top, bottom } = this.path.box
      grid.select(
        this.single ? 0 : this.ws.mode === 'cloud' ? Math.floor((top + bottom) / 2) : grid.view.line,
      )
    }
    if (tool === 'region') {
      const { top, bottom, left, right } = grid.view.area
      const dx = Math.floor((right - left) * 0.33),
        dy = Math.floor((bottom - top) * 0.33)
      this.box({ top: top + dy, bottom: bottom - dy, left: left + dx, right: right - dx })
    }
  }
  refresh() {
    if (this.tool === 'section') this.section(this.grid.overlays.line ?? 0)
    else if (this.tool === 'region' && this.grid.overlays.box) this.box(this.grid.overlays.box, false)
  }
  private controls() {
    const { ds } = this.ws
    $('seriesOpen').hidden =
      this.single ||
      lineCount(ds) < 2 ||
      this.ws.series?.active ||
      this.ws.mode === 'cloud' ||
      this.path.direction !== 'row'
    const section = this.tool === 'section'
    $('surfaceOpen').hidden = section || this.byLine || this.single
    const hasPreset = !this.byLine && this.ws.mode !== 'height' && hasGrilles(ds)
    const compare = this.ws.mode === 'compare'
    const quality = !section && (compare || this.ws.mode === 'height')
    const channel =
      (compare || quality) && this.side === 'free'
        ? `<select id="source" aria-label="分析通道"><option value="height">${section ? '高度' : '高度均值'}</option>${compare ? '<option value="image">灰度</option>' : ''}${quality ? '<option value="coverage">逐行有效率</option>' : ''}</select>`
        : ''
    const toolbar = $('plotTools')
    toolbar.innerHTML = this.single
      ? ds.ordinate
        ? this.yName +
          (ds.pathScale
            ? ' · 剖线'
            : ds.record
              ? ' · 帧 ' + ds.record.frame + ' 行 ' + ds.record.row
              : '')
        : ds.axis
          ? 'XZ 截面'
          : '一维轮廓'
      : channel +
        (section
          ? this.path.controls
          : `${hasPreset ? '<select id="preset" aria-label="分析范围"><option value="free">自由选区</option><option value="left">左格栅</option><option value="right">右格栅</option></select>' : ''}
      ${this.side !== 'free' ? '<select id="band" aria-label="采样带">' + BANDS.map((c, i) => '<option value="' + i + '">列 ' + c + '</option>').join('') + '</select>' : ''}
      ${this.byLine ? `<label class="pair">低于<input type="number" id="coverageMin" min="0" max="100" step="0.1" aria-label="有效率阈值" value="${this.threshold}">%</label><button id="toLow" title="定位最长连续低有效率区间" aria-label="定位最长连续低有效率区间" hidden>定位</button>` : ''}
      ${!this.byLine && this.side === 'free' ? '<button id="peaks" title="查找重复结构">周期</button>' : ''}
      ${this.showPeaks ? '<button id="pRule" title="周期判定条件">规则</button>' : ''}`)
    if ($('pRule'))
      $('pRule').onclick = () => {
        const s = this.patternSpec
        if (s)
          editPattern(ds, s, this.pattern, next => {
            this.rule = next.rule
            this.refresh()
          })
      }
    if (!section && quality && !this.byLine && this.channel === 'height') {
      toolbar.insertAdjacentHTML(
        'beforeend',
        '<button id="roiCloud" title="处理选区点云 (T)" aria-label="处理选区点云">' +
          icon('cloud') +
          '选区点云</button>',
      )
      $('roiCloud').onclick = () => {
        const box = this.grid.overlays.box
        if (box) this.ws.process.open(box)
      }
    }
    if ($('source')) {
      const source = $<HTMLSelectElement>('source')
      source.hidden = this.ws.series?.active
      source.value = this.byLine ? 'coverage' : this.channel
      source.onchange = () => {
        this.byLine = source.value === 'coverage'
        this.channel = source.value === 'image' ? 'image' : 'height'
        this.showPeaks = false
        this.rule = undefined
        this.controls()
        this.refresh()
      }
    }
    if ($('coverageMin')) {
      const limit = input('coverageMin')
      limit.onkeydown = e => {
        if (e.key === 'Enter') limit.blur()
      }
      limit.onchange = () => {
        const next = limit.valueAsNumber
        this.threshold = Number.isFinite(next) ? clamp(next, 0, 100) : this.threshold
        limit.value = String(this.threshold)
        if (this.region) this.showCoverage(this.region)
      }
      $('toLow').onclick = () => {
        const report = this.quality,
          box = this.region?.box
        if (!report || !box || report.where < 0) return
        const at = report.where + Math.floor(report.longest / 2)
        this.grid.go(at, Math.floor((box.left + box.right) / 2))
      }
    }
    if (section && !this.single) {
      this.path.bind()
      if (this.ws.linkable && !this.ws.series?.active) {
        toolbar.insertAdjacentHTML(
          'beforeend',
          '<button id="link3d" title="三维联动 (L)" aria-label="三维联动">' +
            icon('cloud') +
            '</button>',
        )
        pressed(btn('link3d'), this.grid.joint)
        $('link3d').onclick = () => this.ws.toggleLink()
      }
    }
    if (section && !this.single && this.path.direction === 'row') {
      const row = input('rowNumber')
      row.max = String((ds.streamLines ?? ds.rows) - 1)
      row.onchange = () => {
        const old = this.grid.overlays.line ?? 0
        const next = clamp(Math.round(row.valueAsNumber || 0), 0, (ds.streamLines ?? ds.rows) - 1)
        this.jump(old + next - recordAt(ds, old, this.offset).row)
      }
      row.onkeydown = e => {
        if (e.key === 'Enter') row.blur()
      }
      $('rowLess').onclick = () => this.jump((this.grid.overlays.line ?? 0) - 1)
      $('rowMore').onclick = () => this.jump((this.grid.overlays.line ?? 0) + 1)
    }
    if ($('preset')) {
      const preset = $<HTMLSelectElement>('preset')
      preset.value = this.side
      preset.onchange = () => {
        this.side = preset.value as 'left' | 'right' | 'free'
        if (this.side === 'free') {
          this.show('region')
          return
        }
        this.runPreset(true)
      }
    }
    if ($('band')) {
      const band = $<HTMLSelectElement>('band')
      band.value = String(this.band)
      band.onchange = () => {
        this.band = Number(band.value)
        this.runPreset(false)
      }
    }
    if ($('peaks')) {
      pressed(btn('peaks'), this.showPeaks)
      $('peaks').onclick = () => {
        this.showPeaks = !this.showPeaks
        this.rule = undefined
        this.controls()
        this.refresh()
      }
    }
  }
  private get offset() {
    return this.channel === 'height' ? this.ws.settings.offset : 0
  }
  private showCoverage(r: Region) {
    const summary = (this.quality = coverage(r, this.threshold))
    const { below, longest, ranges, values, threshold, where } = summary
    const stats = $('plotStats')
    stats.textContent =
      `低于阈值 ${comma(below)} / ${comma(values.length)} 行` +
      (longest ? '  ·  最长 ' + comma(longest) + ' 行' : '')
    if (longest) {
      const start = recordAt(this.ws.ds, where, this.offset)
      stats.title = `最长连续区间从第 ${start.frame} 帧第 ${start.row} 行开始。有效率按当前筛选条件计算。`
    } else stats.title = '有效率按当前筛选条件计算。'
    $('toLow').hidden = !longest
    this.grid.overlays.ranges = ranges
    this.chart.set({
      values,
      threshold,
      mask: new Uint8Array(values.length).fill(1),
      xName: '相对行',
      yName: '有效率',
    })
    btn('plotExport').disabled = false
    this.grid.refresh()
  }
  private jump(line: number) {
    const grid = this.grid
    const next = clamp(line, 0, grid.view.lines - 1)
    if (
      this.ws.mode === 'cloud' &&
      !this.grid.joint &&
      (next < this.path.box.top || next >= this.path.box.bottom)
    ) {
      this.section(grid.overlays.line ?? 0)
      return
    }
    if (next < grid.view.area.top || next >= grid.view.area.bottom) grid.view.jump(next)
    grid.select(next)
  }
  private runPreset(reframe: boolean) {
    if (this.side === 'free') return
    const { ds } = this.ws
    const box = grille(ds, this.side, BANDS[this.band])!
    this.channel = 'image'
    this.showPeaks = true
    if (this.rule && !this.rule.along) this.rule = undefined
    if (reframe) {
      const view = this.grid.view
      view.line = (box.top + box.bottom) / 2
      view.col = ds.cols / 2
      view.zoomTo(Math.min(view.across / ds.cols, view.along / ((box.bottom - box.top) * 1.35)))
    }
    this.controls()
    this.box(box, false)
  }
  private load() {
    this.stop()
    const task = new AbortController()
    this.work = task
    $('plotStats').textContent = '读取中…'
    $('plotStats').title = ''
    return task.signal
  }
  private error(text: string) {
    $('plotError').hidden = false
    $('plotError').textContent = text
    $('plotStats').textContent = ''
  }
  section(line: number) {
    if (this.tool !== 'section') return
    const segment = this.path.segment
    if (this.ws.ruler.profile) this.ws.ruler.clear()
    const { ds } = this.ws
    if (segment) this.path.rowInfo()
    else if (!this.single) {
      const loc = recordAt(ds, line, this.offset)
      input('rowNumber').value = String(loc.row)
      $('fromFrame').textContent = ds.frames > 1 ? '帧 ' + loc.frame : ''
      const local = this.ws.mode === 'cloud' && !this.grid.joint
      btn('rowLess').disabled = line <= (local ? this.path.box.top : 0)
      btn('rowMore').disabled = line >= (local ? this.path.box.bottom : lineCount(ds)) - 1
    }
    const signal = this.load()
    this.ws.series?.position(line)
    this.timer = window.setTimeout(async () => {
      try {
        const s = segment
          ? await this.ws.client.call(
              'transect',
              { ...segment, channel: this.channel, settings: this.ws.settings },
              signal,
              (d, n) => {
                if (!signal.aborted)
                  $('plotStats').textContent = '读取中 ' + Math.round((d * 100) / n) + '%'
              },
            )
          : await this.ws.client.call(
              'section',
              { line, channel: this.channel, settings: this.ws.settings },
              signal,
            )
        if (signal.aborted) return
        this.content = s
        this.ws.ruler.sectionReady()
        const count = s.valid.reduce((a, b) => a + b, 0)
        const axis = axisOrder(s.x) ? s.x : undefined
        if (count) {
          this.chart.set({
            values: s.values,
            mask: s.valid,
            axis,
            xName: s.path ? '投影 px' : axis ? 'X' : '列',
            yName: this.yName,
          })
          $('plotStats').textContent = '有效 ' + comma(count) + ' / ' + comma(s.values.length)
          this.ws.series?.annotate()
          if (this.ws.mode === 'cloud') this.ws.scene?.drawMeasures()
        } else this.error('这条扫描线没有有效值')
        btn('plotExport').disabled = false
      } catch (e) {
        if (!aborted(e)) this.error(message(e))
      }
    }, 22)
  }
  box(box: Bounds, custom = true) {
    if (this.tool !== 'region') return
    if (custom && this.side !== 'free') {
      this.side = 'free'
      this.showPeaks = false
      this.rule = undefined
      this.controls()
    }
    this.grid.overlays.box = box
    const signal = this.load()
    this.grid.refresh()
    const sampleBand = this.side !== 'free'
    const rule = this.patternSpec?.rule
    if ($('pRule')) $('pRule').textContent = '规则'
    this.timer = window.setTimeout(async () => {
      try {
        const r = await this.ws.client.call(
          'region',
          {
            box,
            channel: this.channel,
            settings: this.ws.settings,
            sampleBand,
            byLine: this.byLine,
            along: rule?.along,
          },
          signal,
        )
        if (signal.aborted) return
        this.region = r
        if (this.byLine) {
          this.showCoverage(r)
          return
        }
        const stats = $('plotStats')
        const full = `有效 ${comma(r.valid)} / ${comma(r.total)}  ·  最小 ${fmt(r.min)}  ·  最大 ${fmt(r.max)}  ·  均值 ${fmt(r.mean)}  ·  标准差 ${fmt(r.deviation)}`
        const result = (this.pattern = rule ? gradePattern(r, rule) : undefined)
        this.peaks = result?.peaks
        const gaps = result?.gaps ?? []
        const variations = result?.changes ?? []
        if (result) {
          const b = btn('pRule')
          b.textContent = result.status === 'info' ? '规则' : result.verdict
          b.dataset.verdict = result.status
          b.title = '周期判定 · ' + result.note
          if (this.needJump && result.where) this.grid.go(result.where.line, result.where.col)
          this.needJump = false
        }
        if (this.peaks) {
          const { main, weak, pitch } = this.peaks
          stats.textContent = `主峰 ${main.length}  ·  弱峰 ${weak.length}  ·  周期 ${pitch} ${r.along ? '行' : '列'}`
          const distances = gaps.map(g => g.gap)
          stats.title =
            (gaps.length
              ? '主峰间距 ' +
                Math.min(...distances) +
                ' – ' +
                Math.max(...distances) +
                '，偏差超过 ' +
                rule!.tolerance +
                '% 的区间着色。'
              : '') +
            '橙点为边界弱峰。' +
            full
          if (variations.length) {
            const worst = result!.worst!
            const btn = document.createElement('button')
            btn.id = 'toGap'
            btn.textContent = '间距偏离 ' + variations.length
            btn.title = '定位间距偏离最大处 · ' + fmt(worst.deviation, 1) + '%'
            btn.onclick = () => {
              const i = Math.round((worst.from + worst.to) / 2)
              const pos = regionPosition(r, i)
              this.grid.go(pos.line, pos.col)
            }
            $('plotTools').append(btn)
            if (r.along)
              this.grid.overlays.ranges = variations.map(g =>
                r.reversed
                  ? [box.bottom - 1 - g.to, box.bottom - g.from]
                  : [box.top + g.from, box.top + g.to + 1],
              )
          }
          this.grid.overlays.indications = [
            ...weak,
            ...(r.along ? [] : variations.flatMap(g => [g.from, g.to])),
          ].map(i => (r.along ? (r.reversed ? box.bottom - 1 - i : box.top + i) : box.left + i))
          this.grid.overlays.indicationsAlong = r.along
        } else {
          stats.textContent = result
            ? result.issue
            : `均值 ${fmt(r.mean)}  ·  范围 ${fmt(r.min)} – ${fmt(r.max)}  ·  有效 ${fmt((r.valid * 100) / r.total, 1)}%`
          stats.title = full
        }
        if (!r.valid) this.error('选区内没有有效值')
        else
          this.chart.set({
            values: r.data,
            mask: r.counts,
            xName: r.along ? '相对行' : '相对列',
            yName: sampleBand ? '中位数' : '均值',
            peaks: this.peaks,
            intervals: variations.map(g => [g.from, g.to]),
          })
        btn('plotExport').disabled = false
        this.grid.refresh()
      } catch (e) {
        if (!aborted(e)) this.error(message(e))
      }
    }, 30)
  }
  track(p?: Location) {
    const s = this.content
    if (!s || this.single || this.ws.ruler.profile || this.ws.series.active) return
    if (!p) {
      this.chart.select(-1, true)
      return
    }
    const k = nearest(s, p),
      target = location(s, k)
    const slack =
      this.ws.mode === 'cloud'
        ? Math.max(1, this.ws.scene?.range?.step ?? 1)
        : Math.max(1, 6 / this.grid.view.scale)
    this.chart.select(Math.hypot(p.line - target.line, p.col - target.col) <= slack ? k : -1, true)
  }
  private onChart(k: number) {
    const o = this.grid.overlays
    delete o.marker
    if (k >= 0) {
      if (this.content) {
        const s = this.content
        o.marker = location(s, k)
        if (this.single || s.path || this.ws.mode === 'cloud')
          readout([
            !this.single ? pair('扫描行', o.marker.line) : undefined,
            pair('列', o.marker.col),
            (s.path ? s.path.sourceX : s.x)
              ? pair('X', fmt(sourceColumn(s, k, o.marker.col), 5))
              : undefined,
            pair(this.yName, fmt(s.values[k], 5), !!s.valid[k]),
          ])
      } else if (this.region) {
        const { box, along, reversed } = this.region
        o.marker = {
          line: along
            ? reversed
              ? box.bottom - 1 - k
              : box.top + k
            : Math.floor((box.top + box.bottom) / 2),
          col: along ? Math.floor((box.left + box.right) / 2) : box.left + k,
        }
      }
    } else if (this.single || this.path.segment || this.ws.mode === 'cloud') readout([])
    if (this.ws.mode === 'cloud') this.ws.scene?.drawMeasures()
    this.grid.refresh()
  }
  private save() {
    closeMenu()
    if (!this.ready) {
      toast('请先选择有效的扫描行或选区')
      return
    }
    const { ds, baseName } = this.ws
    const csv = this.content
      ? this.content.path
        ? pathCsv(this.content, ds, this.offset, this.ws.ruler.scaleValues)
        : sectionCSV(this.content, ds, this.offset)
      : regionCSV(
          this.region!,
          this.peaks,
          ds,
          this.offset,
          this.quality,
          this.ws.settings,
          this.pattern,
          this.side !== 'free',
          this.ws.ruler.scaleValues,
        )
    const suffix = this.content?.path
      ? 'path'
      : this.content
        ? 'line-' + this.content.line
        : this.quality
          ? 'coverage'
          : 'region'
    download(
      new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
      baseName + '-' + suffix + '.csv',
    )
  }
}

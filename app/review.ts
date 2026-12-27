import type { Workspace } from './workspace.ts'
import { $, all, btn, comma, download, fmt, icon, input, pressed, toast } from './ui.ts'
import { aborted } from './client.ts'
import { message, type Scalar } from './model.ts'
import {
  causes,
  standard,
  primaryFinding,
  urgent,
  type Cause,
  type Criteria,
  type Finding,
  type Report,
} from './inspection.ts'
import { findingPosition, inspectionCSV, summarize } from './report.ts'
import { closeDrawer, closeMenu } from './shell.ts'
import { trend } from './trend.ts'
import { centerColumn, minimumStripeRows } from './stripes.ts'

const percent = (n: number, of: number, d = 1) => (of ? fmt((n * 100) / of, d) + '%' : '—')
const row = (name: string, value: string) => `<div><dt>${name}</dt><dd>${value}</dd></div>`
const field = (key: keyof Criteria, title: string, v: number | null, hint = '自动') =>
  `<label>${title}<input id="inspect-${key}" type="number" step="any" min="${key === 'stripe' ? 50 : 0}" ${key === 'stripe' ? 'max="100"' : ['white', 'jump'].includes(key) ? '' : 'max="100" required'} placeholder="${hint}" value="${v ?? ''}"></label>`
function metrics(r: Report, channel: Scalar) {
  const d = summarize(r, channel)
  if (channel === 'height')
    return `<dl>${row('高度有效率', percent(d.valid, d.total))}${row('筛选后保留', percent(d.kept, d.total))}</dl>`
  const max = Math.max(1, ...r.histogram)
  const bars = r.histogram
    .map(
      (n, i) =>
        `<i title="${fmt((i * 100) / 32, 2)}–${fmt(((i + 1) * 100) / 32, 2)}% · ${comma(n)}" style="height:${(100 * n) / max}%"></i>`,
    )
    .join('')
  return (
    (d.known ? `<div class="histogram" aria-label="亮度直方图">${bars}</div>` : '') +
    `<dl>${row('亮度均值', fmt(d.mean, 2))}${d.known ? row('暗部 / 高亮', percent(d.dark, d.known, 2) + ' / ' + percent(d.bright, d.known, 2)) : ''}</dl>`
  )
}
function score(f: Finding) {
  if (f.ref != null) return '同第 ' + f.ref + ' 帧'
  if (f.score == null) return comma(f.end - f.start) + ' 行'
  return fmt(f.score, f.kind === 'jump' ? 3 : 1) + (f.kind === 'jump' ? '' : '%')
}
export class Review {
  private ws: Workspace
  private report?: Report
  private criteria = { ...standard }
  get rules() {
    return { ...this.criteria }
  }
  load(criteria: Criteria, locate?: number) {
    this.criteria = { ...criteria }
    this.report = undefined
    this.open(locate)
  }
  private task?: AbortController
  private key = ''
  private filter: Cause | '' = ''
  private items: Finding[] = []
  private current?: Finding
  private page = 0
  private positionMarker?: (line: number) => void
  private size = 60
  active = false
  constructor(ws: Workspace) {
    this.ws = ws
    const { signal } = ws
    $('quality').addEventListener('click', () => (this.active ? this.close() : this.open()), { signal })
    $('reviewClose').addEventListener('click', () => this.close(), { signal })
    $('reviewExport').addEventListener('click', () => this.save(), { signal })
    signal.addEventListener('abort', () => this.close(), { once: true })
  }
  private get grid() {
    return this.ws.grid!
  }
  mode() {
    const { mode, ds } = this.ws
    $('quality').hidden = !this.ws.grid || mode === 'cloud' || mode === 'passes' || ds.kind === 'profile'
    if ($('quality').hidden) this.close()
    else if (this.active) this.mark()
  }
  private signature() {
    const { offset, floor, ceiling, missing } = this.ws.settings
    return JSON.stringify([offset, floor, ceiling, missing])
  }
  refresh() {
    if (this.key !== this.signature()) {
      this.task?.abort()
      this.task = undefined
      this.report = undefined
      this.current = undefined
      this.items = []
      if (this.active) {
        this.mark()
        this.idle('筛选或偏移已更改')
      }
    } else if (this.active && this.report && $('trend')?.childElementCount) this.drawTrend()
  }
  open(locate?: number) {
    closeDrawer()
    closeMenu()
    this.ws.ruler.close()
    this.ws.measure?.show('none')
    this.active = true
    pressed(btn('quality'), true)
    $('review').hidden = false
    $('workspace').classList.add('auditing')
    this.refresh()
    if (this.report) this.render()
    else void this.run(locate)
  }
  close() {
    this.positionMarker = undefined
    this.task?.abort()
    this.task = undefined
    this.active = false
    $('workspace').classList.remove('auditing')
    $('review').hidden = true
    $('reviewBody').replaceChildren()
    pressed(btn('quality'), false)
    this.grid?.review()
  }
  private idle(reason: string) {
    this.positionMarker = undefined
    btn('reviewExport').hidden = true
    $('reviewBody').innerHTML =
      '<div class="reviewState"><span id="reviewMessage"></span><button class="solid" id="inspectAgain">开始检查</button></div>'
    $('reviewMessage').textContent = reason
    $('inspectAgain').onclick = () => void this.run()
  }
  private async run(locate?: number) {
    this.positionMarker = undefined
    this.task?.abort()
    this.report = undefined
    this.items = []
    this.current = undefined
    this.filter = ''
    this.page = 0
    this.mark()
    const task = (this.task = new AbortController())
    this.key = this.signature()
    btn('reviewExport').hidden = true
    $('reviewBody').innerHTML =
      `<div class="reviewState"><progress max="1" value="0" id="inspectProgress" aria-label="采集检查进度"></progress><span id="inspectCount" role="status">检查中</span><button id="cancelInspect">取消</button></div>`
    $('cancelInspect').onclick = () => {
      task.abort()
      this.task = undefined
      this.idle('已取消')
    }
    try {
      const r = await this.ws.client.call(
        'inspect',
        { settings: this.ws.settings, criteria: this.criteria },
        task.signal,
        (n, total) => {
          $<HTMLProgressElement>('inspectProgress').value = n / total
          $('inspectCount').textContent = '检查中 · ' + Math.floor((n * 100) / total) + '%'
        },
      )
      if (task.signal.aborted) return
      this.report = r
      this.render()
      if (locate !== undefined) {
        const f = primaryFinding(this.items, locate)
        if (f) this.select(this.items.indexOf(f))
      }
    } catch (e) {
      if (!aborted(e) && !task.signal.aborted) this.idle(message(e))
    } finally {
      if (this.task === task) this.task = undefined
    }
  }
  private render() {
    const r = this.report!
    const { image, height } = this.ws.settings
    const c = r.criteria
    const known = r.histogram.some(v => v > 0)
    const options = Object.keys(causes)
      .map(key => {
        const kind = key as Cause
        const n = r.counts[kind]
        return n ? `<option value="${key}">${causes[kind]} · ${comma(n)}</option>` : ''
      })
      .join('')
    btn('reviewExport').hidden = false
    $('reviewBody').innerHTML = `<div class="reviewSummary">
      <div class="reviewTotal">${comma(r.lines)} 行${this.ws.ds.presets === 'demo' ? ' · 抽样示例' : ''}</div>
      ${image ? metrics(r, 'image') : ''}${height ? metrics(r, 'height') : ''}
      ${image && !known ? '<p>未指定白电平，未检查曝光。</p>' : ''}
      ${this.ws.ds.frames > 1 && this.ws.ds.solo == null && !this.ws.ds.streamLines ? '<details id="trendDetails"><summary>逐帧趋势</summary><div id="trend"></div></details>' : ''}
      <details id="criteria"><summary>检查参数</summary>
      ${image ? field('white', '白电平', c.white, '8 位用 255') + field('exposure', '暗部或高亮占比 ≥ %', c.exposure) + field('detail', '相对细节 < %', c.detail) : ''}
      ${height ? field('coverage', '高度有效率 < %', c.coverage) + field('jump', '相邻轮廓差 >', c.jump, fmt(r.jumpLimit, 5)) : ''}
      ${r.lines >= minimumStripeRows && r.cols >= 5 ? field('stripe', '固定窄条 ≥ %', c.stripe ?? null, '关闭') : ''}
      <button id="inspectAgain" class="solid">重新检查</button>
      ${image ? '<p>暗部和高亮取满量程两端各 2%。细节按相邻列灰度变化与近期纹理比较。</p>' : ''}
      ${height ? '<p>有效率按全部位置计算，扣除缺帧、无效值和缺失的配对坐标。轮廓差取同列高度变化绝对值的抽样中位数。</p>' : ''}
      ${r.lines >= minimumStripeRows && r.cols >= 5 ? '<p>固定窄条取 1–4 列，至少 32 行有数据。工件纹理也可能命中。</p>' : ''}
      </details></div>
      ${
        r.findings.length
          ? `<div class="reviewFilter"><select id="reviewFilter" aria-label="筛选检查结果"><option value="">待复核 · ${comma(r.findings.length + r.omitted)}</option>${options}</select><button id="reviewPrev" class="icon" aria-label="上一处" title="上一处">${icon('prev')}</button><button id="reviewNext" class="icon" aria-label="下一处" title="下一处">${icon('next')}</button></div><div id="findingList"></div>`
          : '<div class="reviewClear">' + icon('check') + '未发现超出阈值的区间</div>'
      }
      ${r.omitted ? `<p>另有 ${comma(r.omitted)} 段超出列表及导出上限。</p>` : ''}`
    $('inspectAgain').onclick = () => {
      const next: Criteria = { ...c, stripe: c.stripe }
      for (const key of Object.keys(next) as (keyof Criteria)[]) {
        const el = input('inspect-' + key)
        if (!el) continue
        const v = el.valueAsNumber
        if (!el.checkValidity() || (['exposure', 'white', 'jump'].includes(key) && v <= 0)) {
          el.focus()
          toast('请检查阈值范围')
          return
        }
        if (key === 'white' || key === 'jump' || key === 'stripe') next[key] = el.value === '' ? null : v
        else next[key] = v
      }
      this.criteria = next
      void this.run()
    }
    const panel = $<HTMLDetailsElement>('trendDetails')
    if (panel)
      panel.ontoggle = () => {
        if (panel.isConnected && panel.open && this.report && !$('trend').childElementCount)
          this.drawTrend()
      }
    if (!r.findings.length) return
    const filter = $<HTMLSelectElement>('reviewFilter')
    filter.value = this.filter
    filter.onchange = () => {
      this.filter = filter.value as Cause | ''
      this.current = undefined
      this.page = 0
      this.list()
    }
    $('reviewPrev').onclick = () => this.advance(-1)
    $('reviewNext').onclick = () => this.advance(1)
    this.list()
  }
  private drawTrend() {
    const selected = $<HTMLSelectElement>('trendKind')?.selectedIndex
    this.positionMarker = trend(
      this.ws.ds,
      this.report!,
      this.ws.settings.reverse,
      this.current ? Math.floor((this.current.start + this.current.end - 1) / 2) : this.grid.view.line,
      (channel, line) => {
        this.current = undefined
        if (this.items.length) this.rows()
        if (this.ws.mode !== 'compare' && this.ws.mode !== channel) this.ws.setMode(channel)
        this.mark()
        this.grid.go(line)
      },
      selected,
    )
  }
  private list() {
    const r = this.report!
    this.items = this.filter ? r.findings.filter(f => f.kind === this.filter) : r.findings
    this.rows()
    this.mark()
  }
  private rows() {
    const { ds } = this.ws
    const a = this.page * this.size,
      b = a + this.size
    const section = this.items.slice(a, b)
    const list = $('findingList')
    list.innerHTML =
      (a ? '<button id="beforeFindings">上一页</button>' : '') +
      section
        .map((f, i) => {
          const channel = f.channel === 'image' ? '图像' : '高度'
          return `<button class="finding ${urgent(f.kind) ? 'urgent' : ''}" data-finding="${i + a}" aria-pressed="${f === this.current}"><span>${causes[f.kind]}<small>${channel} · ${findingPosition(ds, this.report!, f)}</small></span><b>${score(f)}</b></button>`
        })
        .join('') +
      (b < this.items.length ? '<button id="moreFindings">下一页</button>' : '')
    list.scrollTop = 0
    for (const el of all('[data-finding]', list))
      el.onclick = () => this.select(Number(el.dataset.finding))
    if ($('beforeFindings'))
      $('beforeFindings').onclick = () => {
        this.page--
        this.rows()
      }
    if ($('moreFindings'))
      $('moreFindings').onclick = () => {
        this.page++
        this.rows()
      }
  }
  private advance(dir: number) {
    if (!this.items.length) return
    const n = this.current ? this.items.indexOf(this.current) + dir : dir > 0 ? 0 : -1
    this.select((this.items.length + n) % this.items.length)
  }
  private select(i: number) {
    const f = (this.current = this.items[i])
    const page = Math.floor(i / this.size)
    if (page !== this.page) {
      this.page = page
      this.rows()
    }
    for (const el of all('[data-finding]')) {
      const selected = Number(el.dataset.finding) === i
      pressed(el, selected)
      if (selected) el.scrollIntoView({ block: 'nearest' })
    }
    if (this.ws.mode !== f.channel && this.ws.mode !== 'compare') this.ws.setMode(f.channel)
    this.mark()
    const v = this.grid.view
    const span = f.end - f.start
    const target = f.band
      ? Math.min(8, v.across / 48)
      : Math.min(v.along / (span + 60), Math.max(0.2, (1.35 * v.across) / v.cols))
    if (v.scale < target || span * v.scale > v.along * 0.95) v.zoomTo(target)
    const line = Math.floor((f.start + f.end - 1) / 2)
    this.positionMarker?.(line)
    this.grid.go(line, f.band && centerColumn(f.band), false)
  }
  private mark() {
    this.grid.review(
      !this.items.length
        ? undefined
        : {
            items: this.items,
            selected: this.current,
            pick: (line, slack) => {
              let best = -1,
                nearest = slack
              this.items.forEach((f, i) => {
                const dist = Math.max(f.start - line, line - f.end, 0)
                if (dist < nearest) {
                  nearest = dist
                  best = i
                }
              })
              if (best >= 0) this.select(best)
              return best >= 0
            },
          },
    )
  }
  private save() {
    if (!this.report) return
    const csv = inspectionCSV(this.ws.ds, this.report)
    download(
      new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
      this.ws.baseName + '-inspection.csv',
    )
  }
}

import { $, all, btn, comma, download, esc, fmt, icon, pressed, toast } from './ui.ts'
import { clamp, recordAt, groupLabel, message, type Bounds, type Location } from './model.ts'
import { aborted } from './client.ts'
import { closeDrawer, closeMenu, onDrawer } from './shell.ts'
import { calibrate } from './calibrate.ts'
import {
  references,
  signs,
  defaultSurface,
  surfaceStatus,
  type SurfaceSpec,
  type SurfaceJob,
  type Surface,
  type Spot,
} from './surface.ts'
import { surfaceCSV, blocksCSV } from './surface-output.ts'
import { peerPosition } from './compare.ts'
import { blockAt } from './blocks.ts'
import { ridgeDetails } from './ridge.ts'
import { surfaceForm } from './surface-form.ts'
import { FeaturePanel } from './feature-ui.ts'
import { LaserPanel } from './laser-ui.ts'
import { laserPossible, type LaserSpec } from './laser.ts'
import type { FeatureSpec } from './feature.ts'
import { select } from './box-fields.ts'
import { stripSurface } from './strip.ts'
import { outline, rasterLayer } from './overlay.ts'
import type { Workspace } from './workspace.ts'

const signed = (n: number) => (n > 0 ? '+' : '') + fmt(n, 4)
const display = (s: Surface, n: number) => (s.spec.model ? fmt(n, 2) : signed(n))
const where = (p: Location) => '行 ' + p.line + ' · 列 ' + p.col
const percentage = (v?: number) => (v == null ? '—' : fmt(100 * v, 1) + '%')
const reviewColors = [
  [0, 0, 0],
  [34, 199, 153],
  [255, 159, 28],
  [220, 73, 151],
  [144, 152, 162],
]
function reviewLayer(s: Surface) {
  const map = s.overlap!.map
  return rasterLayer(s.spec.box, (rgba, k, i) => {
    const code = map[i]
    if (!code) return
    const color = reviewColors[code]
    rgba[k] = color[0]
    rgba[k + 1] = color[1]
    rgba[k + 2] = color[2]
    rgba[k + 3] = code === 4 ? 110 : 230
  })
}
const size = 24
function surfaceLayer(s: Surface, heat: boolean) {
  const peak = s.spec.model ? 100 : Math.max(Math.abs(s.min), Math.abs(s.max)) || 1
  const w = s.spec.box.right - s.spec.box.left,
    b = s.blocks
  return rasterLayer(s.spec.box, (rgba, k, i) => {
    if (b) i = Math.floor(i / w / b.step) * b.width + Math.floor((i % w) / b.step)
    const d = s.delta[i]
    if (!Number.isFinite(d)) {
      rgba[k] = 153
      rgba[k + 1] = 156
      rgba[k + 2] = 160
      rgba[k + 3] = 110
    } else if (heat || s.mask[i]) {
      const mag = Math.min(1, Math.abs(d) / peak)
      rgba[k] = d < 0 ? 42 : 255
      rgba[k + 1] = d < 0 ? 186 : 101
      rgba[k + 2] = d < 0 ? 255 : 54
      rgba[k + 3] = heat ? Math.round(240 * Math.sqrt(mag)) : 220
    }
  })
}
export class SurfacePanel {
  subtool?: FeaturePanel | LaserPanel
  private lastLaser?: LaserSpec
  private previous?: { panel: FeaturePanel; signature: string }
  private ws: Workspace
  private draft?: SurfaceSpec
  private form?: ReturnType<typeof surfaceForm>
  private task?: AbortController
  private done?: { job: SurfaceJob; s: Surface }
  private returnRegion = false
  private signature = ''
  private selected = -1
  active = false
  constructor(ws: Workspace) {
    this.ws = ws
    const on = (id: string, f: () => void) => $(id).addEventListener('click', f, { signal: ws.signal })
    on('surfaceOpen', () => this.toggle())
    on('passDiff', () => this.toggle())
    on('surfaceClose', () => this.close(true))
    on('surfaceScale', () => this.calibrate())
    select('surfaceType').addEventListener(
      'change',
      () => {
        if (!this.active) return
        if (select('surfaceType').value === 'feature') this.openFeature()
        else if (select('surfaceType').value === 'laser') this.openLaser()
        else this.edit(this.draft!)
      },
      { signal: ws.signal },
    )
    on('surfaceExport', () => {
      if (this.subtool) return this.subtool.export()
      if (this.done) {
        const { s, job } = this.done
        download(surfaceCSV(ws.ds, job, s), ws.baseName + '-surface.csv')
      }
    })
    ws.signal.addEventListener('abort', () => this.close(), { once: true })
  }
  private get grid() {
    return this.ws.grid!
  }
  get available() {
    return !!this.grid && this.ws.mode !== 'cloud' && this.ws.ds.kind !== 'profile'
  }
  get caption() {
    if (this.subtool) return this.subtool.caption
    const s = this.done?.s
    if (!s) return
    const p = s.spots[this.selected]
    return [
      s.spec.model ? '像素模型' : '表面偏差',
      s.blocks
        ? s.blocks.step + ' × ' + s.blocks.step + ' 中位数' + (s.match?.center ? ' · 已扣中位差' : '')
        : references[s.spec.baseline],
      surfaceStatus(s).title + ' · ' + s.count + ' 处',
      '有效 ' + fmt((100 * s.valid) / s.total, 2) + '%',
      p
        ? where(p) + ' · ' + display(s, p.peak) + ' ' + s.unit
        : fmt(s.min, 4) + ' 至 ' + fmt(s.max, 4) + ' ' + s.unit,
    ].join('   ')
  }
  selection() {
    if (this.form) return this.form.read()
    if (!this.draft) throw new Error('请先选择表面区域')
    return structuredClone(this.draft)
  }
  private key() {
    const { offset, missing, floor, ceiling } = this.ws.settings
    return JSON.stringify([offset, missing, floor, ceiling, this.ws.ruler.scaleValues])
  }
  resetScale() {
    if (!this.active) this.draft = undefined
  }
  refresh() {
    if (!this.active || this.signature === this.key()) return
    this.signature = this.key()
    if (this.subtool) return this.subtool.refresh()
    if (!this.form) {
      this.edit(this.draft!)
      this.error('数据参数已更改，请重新检测')
    }
  }
  private stop() {
    this.task?.abort()
    this.task = undefined
    this.form = undefined
    this.done = undefined
    this.selected = -1
    $('surface').setAttribute('aria-busy', 'false')
    $('surfaceExport').hidden = $('surfaceScale').hidden = true
    this.grid.setTool('none')
  }
  private suspendTool() {
    if (!this.subtool) return
    if (this.subtool instanceof LaserPanel) {
      this.lastLaser = this.subtool.suspend()
      this.subtool = undefined
      return
    }
    this.previous = this.subtool.suspend()
      ? { panel: this.subtool, signature: this.signature }
      : undefined
    this.subtool = undefined
  }
  close(back = false) {
    if (!this.active) return
    const origin = this.subtool?.origin
    const channel = this.subtool?.channel
    this.suspendTool()
    if (this.form)
      try {
        this.draft = this.form.read()
      } catch {}
    this.active = false
    if (onDrawer(btn('surfaceScale'))) closeDrawer()
    this.stop()
    $('workspace').classList.remove('sweeping')
    $('surface').hidden = true
    $('surfaceBody').replaceChildren()
    if (back && this.returnRegion && this.draft) {
      const m = this.ws.measure!
      m.show('region')
      if (m.source !== (channel ?? this.draft.channel)) m.useSource(channel ?? this.draft.channel)
      m.box(origin ?? this.draft.box)
    }
  }
  toggle() {
    if (this.active) this.close(true)
    else this.open()
  }
  escape() {
    if (this.subtool?.busy) this.subtool.edit()
    else if (this.task) this.edit(this.draft!)
    else this.close(true)
  }
  open(spec?: SurfaceSpec, run = false, locate: boolean | import('./scores.ts').ReviewFilter = false) {
    if (!this.available) return
    closeMenu()
    closeDrawer()
    const { ds, measure, review, ruler } = this.ws
    if (this.ws.mode === 'passes') {
      const target = this.ws.index.groups.find(g => g.id === ds.otherId)
      if (!target) return
      const a = this.grid.view.area
      const channel = ds.defaults.height && ds.otherHeight ? 'height' : 'image'
      const step = channel === 'height' ? 5 : 1
      const span = (n: number) => Math.min(1600, n < step ? n : n - (n % step))
      const width = span(a.right - a.left),
        height = span(a.bottom - a.top)
      const left = Math.floor((a.left + a.right - width) / 2),
        top = Math.floor((a.top + a.bottom - height) / 2)
      spec ??= {
        ...defaultSurface(),
        channel,
        box: { left, right: left + width, top, bottom: top + height },
        baseline: 'peer',
        peer: {
          name: groupLabel(target),
          pass: true,
          reverse: true,
          dx: 0,
          dy: 0,
          radius: 0,
          ...(step > 1 && { block: step }),
        },
      }
      this.ws.setMode(ds.defaults.height ? 'compare' : 'image')
    }
    const box = measure!.tool === 'region' ? this.grid.overlays.box : undefined
    const channel = measure!.active ? measure!.source : this.grid.channel
    if (!spec && !box && this.draft && (this.ws.mode === 'compare' || this.draft.channel === channel))
      spec = this.draft
    if (!spec && ds.strip && !box && channel === 'height' && ruler.scaleValues.z === 0.1)
      spec = stripSurface()
    if (!spec) {
      const area = box ?? this.grid.view.area
      spec = {
        ...defaultSurface(),
        box: area,
        channel,
        baseline: area.bottom - area.top < 3 ? 'row' : 'profile',
      }
    }
    this.returnRegion = !!box
    review.close()
    measure!.show('none')
    this.active = true
    this.signature = this.key()
    $('workspace').classList.add('sweeping')
    $('surface').hidden = false
    select('surfaceType').querySelector<HTMLOptionElement>('[value=laser]')!.hidden =
      !laserPossible(ds) || this.ws.mode === 'height'
    this.edit(spec)
    if (run)
      void this.run().then(() => {
        if (locate && this.done) {
          if (typeof locate === 'string' && this.done.s.overlap) {
            document.querySelector<HTMLButtonElement>('[data-layer=compare]')?.click()
            document
              .querySelector<HTMLButtonElement>(
                locate === 'alarm' ? '[data-match="2"]' : '[data-match="3"]',
              )
              ?.click()
            return
          }
          if (this.done.s.spots.length)
            document.querySelector<HTMLButtonElement>('[data-spot="0"]')?.click()
          else $('dGap')?.click()
        }
      })
  }
  openLaser(s?: LaserSpec, run = false, locate?: number) {
    if (!this.available || !laserPossible(this.ws.ds) || this.ws.mode === 'height') return
    if (!this.active) this.open()
    const b = this.grid.overlays.box ?? this.draft!.box
    if (onDrawer(btn('surfaceScale'))) closeDrawer()
    this.suspendTool()
    this.stop()
    select('surfaceType').value = 'laser'
    this.subtool = new LaserPanel(this.ws, b, s ?? (this.returnRegion ? undefined : this.lastLaser))
    this.subtool.start(run, locate)
  }
  openFeature(s?: FeatureSpec, run = false, locate = false) {
    if (!this.available) return
    if (!this.active) this.open(s ? { ...defaultSurface(), channel: s.channel, box: s.box } : undefined)
    if (this.form)
      try {
        this.draft = this.form.read()
      } catch {}
    const channel = s?.channel ?? this.draft!.channel
    const box = s?.box ?? this.grid.overlays.box ?? this.draft!.box
    if (onDrawer(btn('surfaceScale'))) closeDrawer()
    this.stop()
    this.suspendTool()
    select('surfaceType').value = 'feature'
    const last = this.previous
    const reuse =
      !s &&
      last &&
      this.signature === last.signature &&
      (this.ws.mode === 'compare' || last.panel.channel === channel) &&
      (!this.returnRegion ||
        (Object.keys(box) as (keyof Bounds)[]).every(k => last.panel.origin[k] === box[k]))
    this.subtool = reuse ? last.panel : new FeaturePanel(this.ws, box, channel)
    this.subtool.start(s, run, locate)
  }
  private calibrate() {
    try {
      const { ruler, ds } = this.ws,
        s = this.selection(),
        depth = s.channel === 'height'
      calibrate(
        this.ws,
        depth ? [ds.axis || ds.paired ? 'x' : 'column', 'pitch', 'z'] : ['column', 'pitch'],
        next => {
          if (depth && ruler.scaleValues.z !== next.z) {
            s.tolerance = null
            delete s.level
          }
          ruler.setScale(next)
          this.signature = this.key()
          this.edit(s)
        },
        btn('surfaceScale'),
      )
    } catch (e) {
      toast(message(e))
    }
  }
  box(box: Bounds) {
    if (this.subtool) return this.subtool.box(box)
    this.form?.box(box)
  }
  private edit(spec: SurfaceSpec) {
    this.suspendTool()
    select('surfaceType').value = 'surface'
    this.stop()
    this.draft = spec
    $('surfaceScale').hidden = false
    this.grid.setTool('region')
    this.form = surfaceForm(
      this.ws,
      spec,
      b => {
        this.grid.overlays.box = b
        this.grid.refresh()
      },
      () => void this.run(),
    )
  }
  private error(error: string) {
    $('dError').textContent = error
    $('dError').hidden = false
    $('dError').scrollIntoView({ block: 'nearest' })
  }
  private async run() {
    let spec: SurfaceSpec
    try {
      spec = this.selection()
    } catch (e) {
      this.error(message(e))
      return
    }
    this.stop()
    this.draft = spec
    const { settings, client, ruler } = this.ws
    const job = structuredClone({ settings, spec, scale: ruler.scaleValues })
    const task = (this.task = new AbortController())
    $('surface').setAttribute('aria-busy', 'true')
    $('surfaceBody').innerHTML =
      '<div class="reviewState"><progress id="dProgress" max="100" value="0" aria-label="表面检测进度"></progress><span>正在检测</span><button id="dCancel">取消</button></div>'
    $('dCancel').onclick = () => this.escape()
    try {
      const s = await client.call('surface', job, task.signal, n => {
        $<HTMLProgressElement>('dProgress').value = n
      })
      if (!task.signal.aborted) this.report(job, s)
    } catch (e) {
      if (aborted(e) || task.signal.aborted) return
      this.edit(spec)
      this.error(message(e))
    }
  }
  private jump(p: Location) {
    const v = this.grid.view
    const b = (p as Spot).box
    const scale = b
      ? Math.min(14, v.across / (b.right - b.left + 32), v.along / (b.bottom - b.top + 48))
      : 3
    v.scale = clamp(Math.max(v.scale, scale), v.minimum, v.maximum)
    this.grid.go(p.line, p.col, false)
  }
  private report(job: SurfaceJob, s: Surface) {
    this.stop()
    this.done = { job, s }
    const { spec: q, match: m, spots, overlap: o, blocks } = s,
      { title, rejected, incomplete, limited, uncertain } = surfaceStatus(s)
    const amount = blocks ? ' 块' : ' px'
    const style = rejected ? 'over' : incomplete || !limited ? 'warn' : 'ok'
    const body = $('surfaceBody')
    $('surfaceExport').hidden = false
    const label = m ? esc(m.name) : references[q.baseline]
    const shift = m?.pass
      ? `<div class="dMatch">过车配准 · 估计<b>灰度相关 ${m.score === null ? '—' : fmt(m.score, 3)}</b></div>`
      : m
        ? `<div class="dMatch">偏移 ${m.dx} 列 · ${m.dy} 行${m.reverse ? ' · 反向' : ''} <b>${m.score === null ? '手动' : '相关 ' + fmt(m.score, 4)}</b></div>`
        : ''
    const limit = (limited ? '限值 ' : '筛查 ') + fmt(s.threshold, 4) + ' ' + s.unit
    const warnings = [
      s.seenTraining && '训练用图，未计入独立评估',
      s.maskIssue && esc(s.maskIssue),
      uncertain
        ? '灰度相关不足，差值仅供复核'
        : incomplete
          ? s.valid
            ? '低于设定的 ' + q.minValid + '%'
            : '没有可比数据'
          : null,
      s.count > spots.length ? '仅列出峰值前 ' + spots.length + ' 处' : null,
    ].filter(Boolean)
    body.innerHTML = `<div id="dReport">
    <div class="sTop">
     <div class="sSummary"><strong class="${style}" id="dVerdict">${title}</strong><span>${comma(s.count)} 处</span><button id="dEdit">${icon('tune')}调整</button></div>
     <div class="sHeadline"><span>${label}</span><small>${limit}</small></div>
     ${shift}
     ${blocks ? `<div class="dMatch">${blocks.step} × ${blocks.step} 中位数<b>${m?.center ? '已扣' : '中位差'} ${signed(blocks.median)}</b></div>` : ''}
     <div class="sStats"><div>最小<b>${display(s, s.min)}</b></div><div>均方根<b>${fmt(s.rms, 4)}</b></div><div>最大<b>${display(s, s.max)}</b></div></div>
     <div class="dCoverage">${blocks ? '可比 ' + comma(s.valid) + ' 块' : '有效'} ${fmt((100 * s.valid) / s.total, 2)}% ${q.ridge ? ' · 两侧各 ' + q.ridge.radius + ' px 未比较' : ''} ${s.firstMissing ? `<button id="dGap" title="${where(s.firstMissing)}">定位缺测</button>` : ''}</div>
     ${warnings.length ? `<p class="dWarning">${warnings.join(' · ')}</p>` : ''}
    </div>
    <div class="sTabs"><button data-layer="spots">标记</button><button data-layer="heat">${q.model ? '分数图' : '偏差图'}</button>${o ? '<button data-layer="compare" title="对照参考掩膜">核对</button>' : ''}<button data-layer="off">原图</button></div>
    ${
      o
        ? `<div id="overlapReport" hidden><div class="sStats">
      <div>精确率<b>${percentage(o.precision)}</b></div><div>召回率<b>${percentage(o.recall)}</b></div><div>交并比<b>${percentage(o.iou)}</b></div>
      </div><div id="scoreKey">${['命中', '误报', '漏检']
        .map((name, i) => {
          const count = [o.hit, o.extra, o.missed][i]
          return `<button data-match="${i + 1}" ${count ? '' : 'disabled'} title="${name}像素 · ${comma(count)}"><i style="background:rgb(${reviewColors[i + 1].join(',')})"></i>${name} ${comma(count)}</button>`
        })
        .join(
          '',
        )}</div>${o.unknown ? `<div class="dCoverage">未比较 ${comma(o.unknown)} px · 其中参考前景 ${comma(o.unknownTarget)} px</div>` : ''}</div>`
        : ''
    }
    <div class="dScale">${q.model ? '<span>0</span><i class="dModel"></i><span>100 分</span>' : '<span>负偏差</span><i></i><span>正偏差</span>'}</div>
    <div id="dList"></div>
    <div id="dAt" hidden></div>
    <div class="sFoot"><button id="dSave">保存方案</button>${blocks ? '<button id="dBlocks">逐块 CSV</button>' : ''}<button id="dDetails">检测详情 ${icon('down')}</button></div>
    <dl id="dMore" hidden></dl></div>`
    body.scrollTop = 0
    if ($('dGap'))
      $('dGap').onclick = () => {
        this.selected = -1
        this.jump(s.firstMissing!)
        this.at(s)
      }
    $('dEdit').onclick = () => this.edit(q)
    if (blocks) {
      const button = btn('dBlocks')
      button.onclick = async () => {
        const task = (this.task = new AbortController())
        button.disabled = true
        try {
          const csv = await blocksCSV(this.ws.ds, job, s, task.signal)
          if (!task.signal.aborted) download(csv, this.ws.baseName + '-blocks.csv')
        } catch (e) {
          if (!task.signal.aborted) toast(message(e))
        } finally {
          if (this.task === task) this.task = undefined
          button.disabled = false
        }
      }
    }
    $('dSave').onclick = () => $('savePlan').click()
    $('dDetails').onclick = () => {
      const dl = $('dMore')
      dl.hidden = !dl.hidden
      if (dl.hidden) return
      const b = q.box
      const details = [
        ['通道', q.channel === 'image' ? '灰度' : this.ws.ds.paired ? 'R / X' : '高度'],
        ['列', b.left + ' – ' + (b.right - 1)],
        ['扫描行', b.top + ' – ' + (b.bottom - 1)],
        ...(q.model
          ? [
              ['训练图', q.model.sources.length + ' 张 · 含前景 ' + q.model.foregroundImages + ' 张'],
              ['采样数', comma(q.model.samples)],
              ['树数量', String(q.model.trees.length)],
            ]
          : [['方向', signs[q.sign]]]),
        ['基准', references[q.baseline] + (q.level !== undefined ? ' · ' + q.level : '')],
        [q.model ? '平均分' : '平均偏差', fmt(s.mean, 5) + ' ' + s.unit],
        ['峰谷差', fmt(s.max - s.min, 5) + ' ' + s.unit],
        [blocks ? '最小连片' : '最小面积', q.minimum + amount],
        ...(q.ridge ? ridgeDetails(q.ridge) : []),
        ['标记', comma(s.flagged) + amount],
        ['剔除小区', comma(s.small) + amount],
        ['可比较', comma(s.valid) + ' / ' + comma(s.total)],
        [blocks ? '最低可比率' : '最低有效率', q.minValid + '%'],
        ...(blocks
          ? [
              ['边缘不足整块', comma(blocks.partial) + ' 块'],
              ['最低采样', blocks.interleaved ? '30% · 隔列覆盖 80%' : '80%'],
              ['原始中位差', signed(blocks.median) + ' ' + s.unit],
              ['扣除量', signed(blocks.offset) + ' ' + s.unit],
            ]
          : []),
        ...(o
          ? [
              ['参考掩膜', this.ws.ds.annotation!],
              ['核对范围', '选区内可比较像素'],
              ['正确背景', comma(o.clear) + ' px'],
            ]
          : []),
        ...(m?.score != null ? [['匹配采样', m.pairs + ' / ' + m.total]] : []),
      ]
      dl.innerHTML = details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')
      dl.scrollIntoView({ block: 'nearest' })
    }
    const layers = all('[data-layer]', body)
    for (const b of all('[data-match]', body))
      b.onclick = () => {
        const i = o!.map.indexOf(Number(b.dataset.match))
        const width = q.box.right - q.box.left
        if (i >= 0) {
          this.selected = -1
          this.jump({ line: q.box.top + Math.floor(i / width), col: q.box.left + (i % width) })
          this.at(s)
        }
      }
    const draw = (mode: string) => {
      const compare = mode === 'compare'
      const paint =
        mode === 'off' ? undefined : compare ? reviewLayer(s) : surfaceLayer(s, mode === 'heat')
      if (o) $('overlapReport').hidden = !compare
      body.querySelector<HTMLElement>('.dScale')!.hidden =
        compare || mode === 'off' || (!!s.spec.model && mode !== 'heat')
      for (const el of layers) pressed(el, el.dataset.layer === mode)
      this.grid.overlays.paint = paint
        ? (ctx, v, channel) => {
            ctx.save()
            if (channel === q.channel) paint(ctx, v)
            ctx.lineWidth = 1.25
            outline(ctx, v, q.box, '#79f0d1')
            const selected = spots[this.selected]
            if (selected) {
              ctx.lineWidth = 3
              outline(ctx, v, selected.box, '#0a1c2a', 3)
              ctx.lineWidth = 1.5
              outline(ctx, v, selected.box, '#fff', 3)
            }
            ctx.restore()
          }
        : undefined
      this.grid.refresh()
    }
    for (const el of layers) el.onclick = () => draw(el.dataset.layer!)
    draw('spots')
    this.rows(s, 0)
    const a = this.grid.view.area,
      b = q.box
    if (a.left >= b.right || a.right <= b.left || a.top >= b.bottom || a.bottom <= b.top)
      this.grid.go(Math.floor((b.top + b.bottom) / 2), Math.floor((b.left + b.right) / 2), false)
  }
  private rows(s: Surface, page: number) {
    const { spots } = s,
      el = $('dList'),
      start = page * size
    el.innerHTML =
      spots
        .slice(start, start + size)
        .map(
          (p, i) =>
            `<button data-spot="${start + i}"><span>${where(p)}</span><small>${comma(p.count)}${s.blocks ? ' 块' : ' px'}</small><b class="${p.peak > 0 ? 'positive' : 'negative'}">${display(s, p.peak)}</b></button>`,
        )
        .join('') +
      (spots.length > size
        ? `<div class="sPages"><button id="dPrev" ${page ? '' : 'disabled'}>上一页</button><span>${page + 1} / ${Math.ceil(spots.length / size)}</span><button id="dNext" ${start + size >= spots.length ? 'disabled' : ''}>下一页</button></div>`
        : '')
    for (const b of all('[data-spot]', el))
      b.onclick = () => {
        this.selected = Number(b.dataset.spot)
        this.jump(spots[this.selected])
        this.at(s)
      }
    if ($('dNext')) {
      $('dNext').onclick = () => this.rows(s, page + 1)
      $('dPrev').onclick = () => this.rows(s, page - 1)
    }
    el.scrollTop = 0
    this.at(s)
  }
  private at(s: Surface) {
    const p = s.spots[this.selected],
      el = $('dAt')
    for (const b of all('[data-spot]', $('dList'))) pressed(b, Number(b.dataset.spot) === this.selected)
    el.hidden = !p
    if (!p) return
    const { box: b } = p,
      { ds } = this.ws
    const r = recordAt(ds, p.line, s.spec.channel === 'height' ? this.done!.job.settings.offset : 0)
    const loc =
      ds.frames > 1 && !ds.streamLines ? '帧 ' + r.frame + ' · 行 ' + r.row + ' · 列 ' + p.col : where(p)
    const area = s.pixelArea
      ? fmt(s.pixelArea * p.count, 4) + ' mm²'
      : p.count + (s.blocks ? ' 块' : ' px')
    el.innerHTML = `<strong>${loc}</strong><span>${area}</span><span>${b.right - b.left} × ${b.bottom - b.top} px</span><span>均值 ${display(s, p.mean)} ${s.unit}</span>`
    if (s.match) {
      const ref = peerPosition(s.match, p.col, p.line)
      el.innerHTML += `<span class="dPeerAt">参考帧 ${ref.frame} · 行 ${ref.row} · 列 ${ref.col}</span>`
    }
    if (s.blocks) {
      const a = s.blocks,
        k = blockAt(a, p)
      el.innerHTML += `<span>当前 ${fmt(a.current[k], 4)} · ${a.count[k]} 点</span><span>参考 ${fmt(a.reference[k], 4)} · ${a.refCount[k]} 点</span>`
    }
  }
}

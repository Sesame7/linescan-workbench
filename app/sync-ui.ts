import {
  type Alignment,
  type AlignmentSpec,
  defaultAlignment,
  checkAlignment,
  alignmentCSV,
  alignmentStatus,
} from './alignment.ts'
import { message, lineCount, type Bounds } from './model.ts'
import { aborted } from './client.ts'
import { $, all, download, esc, fmt, input, pressed } from './ui.ts'
import { closeMenu, closeDrawer } from './shell.ts'
import { mixForm, bindMix } from './mix.ts'
import { bindBox, boxFields, numeric } from './box-fields.ts'
import { outline } from './overlay.ts'
import type { Workspace } from './workspace.ts'
import { TimingView } from './timing-ui.ts'
import { FlatView } from './flat-ui.ts'
import { supportsFlat } from './flat-field.ts'
import type { TimingSpec } from './timing.ts'
import type { PlanAction } from './plan.ts'

const signed = (n: number | null) => (n === null ? '—' : (n > 0 ? '+' : '') + n)
export class SyncPanel {
  active = false
  private ws: Workspace
  private timing: TimingView
  private flat: FlatView
  private task?: AbortController
  private roi?: ReturnType<typeof bindBox>
  private draft?: AlignmentSpec
  private result?: Alignment
  private signature = ''
  private at = -1

  constructor(ws: Workspace) {
    this.ws = ws
    this.timing = new TimingView(ws)
    this.flat = new FlatView(ws)
    $('syncFlat').addEventListener(
      'click',
      () => {
        if (!this.flat.active && supportsFlat(ws.ds)) {
          const box = this.roi?.read()
          this.show('flat')
          this.flat.open(box)
        }
      },
      { signal: ws.signal },
    )
    $('syncLag').addEventListener(
      'click',
      () => {
        if (this.timing.active || this.flat.active) this.open()
      },
      { signal: ws.signal },
    )
    $('syncTime').addEventListener(
      'click',
      () => {
        if (!this.timing.active) this.openTiming()
      },
      { signal: ws.signal },
    )
    $('syncClose').addEventListener('click', () => this.close(), { signal: ws.signal })
    $('syncExport').addEventListener(
      'click',
      () => {
        if (this.timing.active) return this.timing.download()
        if (this.flat.active) return this.flat.download()
        if (this.result)
          download(alignmentCSV(ws.ds, this.result, ws.settings), ws.baseName + '-alignment.csv')
      },
      { signal: ws.signal },
    )
    ws.signal.addEventListener('abort', () => this.close(), { once: true })
  }
  get available() {
    return (
      !!this.ws.grid &&
      !this.ws.ds.cut?.motion &&
      this.ws.ds.kind !== 'profile' &&
      lineCount(this.ws.ds) > 1
    )
  }
  get flatJob() {
    return this.flat.snapshot()
  }
  restoreFlat(job: import('./flat-field.ts').FlatJob) {
    this.show('flat')
    this.flat.restore(job)
  }
  private get paired() {
    const { ds } = this.ws
    return !!(
      this.ws.grid &&
      ds.defaults.image &&
      ds.defaults.height &&
      ds.cols >= 4 &&
      lineCount(ds) >= 48
    )
  }
  get canSave() {
    if (this.flat.active) return false
    return this.timing.active ? this.timing.canSave : this.active && !this.task
  }
  action(): PlanAction {
    if (this.timing.active) return { kind: 'timing', spec: this.timing.selection() }
    return { kind: 'alignment', spec: this.selection() }
  }
  get caption() {
    if (this.flat.active) return this.flat.caption
    if (this.timing.active) return this.timing.caption
    const r = this.result
    if (!r || !this.active) return
    return [
      '高度偏移 ' + signed(this.ws.settings.offset) + ' 行',
      '估计 ' + signed(r.estimate) + ' 行',
      r.good + '/' + r.sections.length + ' 窗',
      r.reason || alignmentStatus(r, this.ws.settings.offset).verdict,
    ].join('   ')
  }
  private get grid() {
    return this.ws.grid!
  }
  private key() {
    const { floor, ceiling, missing } = this.ws.settings
    return JSON.stringify([floor, ceiling, missing])
  }
  private reset() {
    this.task?.abort()
    this.task = undefined
    this.roi = undefined
    this.result = undefined
    this.at = -1
    this.grid.setTool('none')
    $('syncExport').hidden = true
    $('sync').setAttribute('aria-busy', 'false')
  }
  close() {
    if (!this.active) return
    this.timing.close()
    this.flat.close()
    if (this.roi)
      try {
        this.draft = this.selection()
      } catch {}
    this.reset()
    this.active = false
    $('sync').hidden = true
    $('syncBody').replaceChildren()
    $('workspace').classList.remove('sweeping')
  }
  escape() {
    if (this.timing.cancel() || this.flat.cancel()) return
    if (this.task) this.edit(this.draft!)
    else this.close()
  }
  refresh() {
    if (!this.active || this.timing.active) return
    if (this.flat.active) return this.flat.refresh()
    if (this.key() !== this.signature) {
      this.signature = this.key()
      if (!this.roi) {
        this.edit(this.draft!)
        this.error('筛选已更改，请重新估计')
      }
    } else if (this.result) this.report(this.result)
    else if (this.roi) input('cOffset').value = String(this.ws.settings.offset)
  }
  private show(tab: 'time' | 'lag' | 'flat') {
    closeMenu()
    closeDrawer()
    const ws = this.ws
    ws.review.close()
    if (tab === 'lag') ws.setMode('compare')
    else if (tab === 'flat' && ws.mode !== 'compare') ws.setMode('image')
    else if (ws.mode === 'cloud' || ws.mode === 'passes')
      ws.setMode(this.paired ? 'compare' : ws.settings.image ? 'image' : 'height')
    ws.measure!.show('none')
    this.active = true
    this.signature = this.key()
    $('workspace').classList.add('sweeping')
    $('sync').hidden = false
    $('syncLag').hidden = !this.paired
    $('syncFlat').hidden = !supportsFlat(ws.ds)
    $('syncTabs').hidden = !this.paired && $('syncFlat').hidden
    pressed($('syncLag'), tab === 'lag')
    pressed($('syncTime'), tab === 'time')
    pressed($('syncFlat'), tab === 'flat')
  }
  openTiming(spec?: TimingSpec, run = false, locate?: number) {
    if (!this.available) return
    this.show('time')
    this.timing.open(spec, run, locate)
  }
  open(spec?: AlignmentSpec, run = false, locate?: number) {
    if (!this.available) return
    if (!this.paired) return this.openTiming()
    const ws = this.ws
    const box = ws.measure!.tool === 'region' ? this.grid.overlays.box : undefined
    if (!spec && !box) spec = this.draft
    if (!spec) {
      spec = defaultAlignment(ws.ds)
      if (box && box.bottom - box.top >= 48 && box.right - box.left >= 4) {
        spec.box = box
        spec.windows = Math.min(spec.windows, Math.max(1, Math.floor((box.bottom - box.top) / 1600)))
      }
    }
    this.show('lag')
    this.edit(spec)
    if (run) void this.run(locate)
  }
  box(b: Bounds) {
    if (this.flat.active) return this.flat.box(b)
    this.roi?.set(b)
  }
  selection() {
    if (!this.roi) return structuredClone(this.draft!)
    const n = (id: string) => input(id).valueAsNumber
    return checkAlignment(this.ws.ds, {
      box: this.roi.read(),
      center: n('cCenter'),
      radius: n('cRadius'),
      windows: n('cWindows'),
      tolerance:
        input('cTolerance').value === '' && !input('cTolerance').validity.badInput
          ? null
          : n('cTolerance'),
    })
  }
  private error(s: string) {
    $('cError').textContent = s
    $('cError').hidden = false
  }
  private offsetControls() {
    const settings = this.ws.settings
    bindMix(this.grid, 'sync')
    const offset = input('cOffset')
    offset.onchange = () => {
      const v = offset.valueAsNumber
      if (!Number.isSafeInteger(v) || Math.abs(v) > 1e6) {
        offset.value = String(settings.offset)
        this.error('偏移需为 ±100 万以内的整数行')
        return
      }
      settings.offset = v
      $('cError').hidden = true
      this.ws.apply()
    }
    offset.onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault()
        offset.blur()
      }
    }
    $('cReset').onclick = () => {
      settings.offset = this.ws.ds.defaults.offset
      this.ws.apply()
    }
  }
  private header() {
    return `${mixForm('sync')}<div class="sGroup"><span>高度偏移</span><div class="dUnit">${numeric('cOffset', '高度偏移行数', this.ws.settings.offset)}<span>行</span><button id="cReset" type="button">还原</button></div></div>
    <p class="danger" id="cError" hidden></p>`
  }
  private edit(spec: AlignmentSpec) {
    this.reset()
    this.draft = spec
    const { ds } = this.ws
    const body = $('syncBody')
    body.innerHTML = `<form id="syncForm">
      <div class="sBlock">${this.header()}</div>
      <div class="sBlock">
        <div class="sChecks">
          <label>搜索中心（行）${numeric('cCenter', '搜索中心', spec.center)}</label>
          <label>搜索半径（行）${numeric('cRadius', '搜索半径', spec.radius, 'min="1" max="8192"')}</label>
          <label>窗口数${numeric('cWindows', '窗口数', spec.windows, 'min="1" max="15"')}</label>
          <label>允许误差（行）${numeric('cTolerance', '允许误差', spec.tolerance, 'min="0" placeholder="未设限"')}</label>
        </div>
        <details id="cBounds"><summary>估计范围</summary><div class="sBlock">${boxFields(ds, spec.box)}</div></details>
      </div>
      <div class="sButtons"><button id="cSave" type="button">保存方案</button><button id="cRun" class="solid">估计偏移</button></div>
    </form>`
    this.grid.setTool('region')
    this.roi = bindBox(
      ds,
      () => this.grid.view.area,
      b => {
        this.grid.overlays.box = b
        this.grid.refresh()
      },
    )
    this.offsetControls()
    $('cSave').onclick = () => $('savePlan').click()
    $('syncForm').onsubmit = e => {
      e.preventDefault()
      void this.run()
    }
  }
  private async run(locate?: number) {
    let spec: AlignmentSpec
    try {
      spec = this.selection()
    } catch (e) {
      this.error(message(e))
      return
    }
    this.reset()
    this.draft = spec
    const task = (this.task = new AbortController())
    $('sync').setAttribute('aria-busy', 'true')
    $('syncBody').innerHTML =
      `<div class="reviewState"><progress id="cProgress" aria-label="校对进度" max="100" value="0"></progress><span>正在估计偏移</span><button id="cCancel">取消</button></div>`
    $('cCancel').onclick = () => this.escape()
    try {
      const r = await this.ws.client.call(
        'align',
        { settings: this.ws.settings, spec },
        task.signal,
        n => {
          $<HTMLProgressElement>('cProgress').value = n
        },
      )
      if (!task.signal.aborted) {
        this.report(r)
        if (locate !== undefined) {
          const index = r.sections.findIndex(s => s.start === locate)
          all('[data-lag]', $('syncBody'))[index]?.click()
        }
      }
    } catch (e) {
      if (task.signal.aborted || aborted(e)) return
      this.edit(spec)
      this.error(message(e))
    }
  }
  private report(r: Alignment) {
    this.task = undefined
    this.result = r
    $('sync').setAttribute('aria-busy', 'false')
    $('syncExport').hidden = false
    const { settings } = this.ws
    const { outside, verdict, limited } = alignmentStatus(r, settings.offset)
    const allow = !r.reason && r.estimate !== null && Math.abs(r.estimate) <= 1e6
    const body = $('syncBody')
    const list = r.sections
      .map(
        (v, i) =>
          `<button data-lag="${i}" title="${v.start} – ${v.end - 1} 行 · 覆盖 ${fmt(100 * v.coverage, 1)}%" class="${v.issue ? 'sBrief' : outside.includes(v) ? 'cOver' : ''}"><span>${v.start} – ${v.end - 1}</span><strong>${v.score === -1 ? '—' : signed(v.offset)}</strong><span>${esc(v.issue) || (v.score < 0 ? '—' : fmt(v.score, 3))}</span></button>`,
      )
      .join('')
    body.innerHTML = `<div id="syncForm"><div class="sBlock">${this.header()}</div>
      <div class="sBlock">
        <div class="sHeadline"><span>${allow ? '估计偏移' : '待复核'}　${signed(r.estimate)}${r.estimate === null ? '' : ' 行'}</span>
          ${allow && settings.offset !== r.estimate ? '<button type="button" id="cApply" class="solid">应用</button>' : '<button id="cEdit">调整范围</button>'}</div>
        <div class="dCoverage"><span>可信 ${r.good}/${r.sections.length} 窗</span><span>极差 ${r.spread ?? '—'} 行</span>${limited ? `<b class="${outside.length ? 'cOver' : ''}">${verdict}</b>` : ''}</div>
        ${r.reason ? '<span class="dWarning">' + esc(r.reason) + '</span>' : ''}
        <div id="cList"><div><span>扫描行</span><span>偏移</span><span>相关性</span></div>${list}</div>
      </div>
      <div class="sActions"><button id="cSave">保存方案</button>${allow && settings.offset !== r.estimate ? '<button id="cEdit">调整范围</button>' : ''}</div></div>`
    this.offsetControls()
    $('cEdit').onclick = () => this.edit(r.spec)
    $('cSave').onclick = () => $('savePlan').click()
    if ($('cApply'))
      $('cApply').onclick = () => {
        settings.offset = r.estimate!
        this.ws.apply()
      }
    const buttons = all('[data-lag]', body)
    const mark = () => buttons.forEach((el, i) => pressed(el, i === this.at))
    mark()
    buttons.forEach(
      (el, i) =>
        (el.onclick = () => {
          this.at = i
          mark()
          const { start, end } = r.sections[i],
            area = { ...r.spec.box, top: start, bottom: end }
          this.grid.overlays.paint = (ctx, v) => {
            ctx.save()
            ctx.lineWidth = 2
            outline(ctx, v, area, '#81ffe0')
            ctx.restore()
          }
          this.grid.go(Math.floor((start + end - 1) / 2), Math.floor((area.right + area.left - 1) / 2))
        }),
    )
  }
}

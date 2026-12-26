import type { Workspace } from './workspace.ts'
import type { Camera, Pose } from './camera.ts'
import { message, recordAt, lineCount, inputPoint, type Bounds } from './model.ts'
import { $, btn, all, comma, download, fmt, icon, pressed, toast } from './ui.ts'
import { closeDrawer, closeMenu, onDrawer } from './shell.ts'
import { cloudAxes } from './scale.ts'
import { aborted } from './client.ts'
import { defaults, type Processed, type Parameters } from './processing.ts'
import { partsCSV } from './process-output.ts'
import {
  dimension,
  dimensionBox,
  preview,
  partId,
  stages,
  tint,
  signed,
  type Stage,
} from './process-view.ts'
import { directions, options } from './process-options.ts'
import { paintMarks } from './marks.ts'
import { fitPlane } from './geometry.ts'
import { traceOverlay, framePart, sourceOverlay } from './trace.ts'
import { refineJob, originalMembers, type Refinement } from './refinement.ts'
import { dimensions, evaluateParts } from './part-rule.ts'

const percent = (x: number) => fmt(x * 100, 1) + '%'
const tool = (id: string, title: string, svg: string) =>
  `<button id="${id}" title="${title}" aria-label="${title}" class="icon">${icon(svg)}</button>`
const field = (name: string, value: string) => `<dt>${name}</dt><dd>${value}</dd>`

export class Processing {
  private ws: Workspace
  private task?: AbortController
  private result?: Processed
  private refined = new Map<number, Refinement>()
  private params: Parameters
  private fixedAxes = ''
  get canSavePlan() {
    return (
      this.active && !this.measuring && !this.task && !this.picking && !!this.result && this.scene.loaded
    )
  }
  get recipe() {
    const params = structuredClone(this.params)
    const d = this.result?.datum
    if (d?.source === 'manual' || d?.source === 'fixed')
      params.fixed = { center: d.center, normal: d.normal }
    else delete params.fixed
    params.anchors = []
    const s = this.scene.scope,
      ds = this.ws.ds
    const full =
      !this.ws.grid || (s.left === 0 && s.top === 0 && s.right === ds.cols && s.bottom === lineCount(ds))
    return { params, area: full ? null : { ...s } }
  }
  load(params: Parameters, area: Bounds | null) {
    this.close()
    this.invalidate()
    this.params = structuredClone(params)
    this.fixedAxes = JSON.stringify(this.axes)
    const scope = this.ws.grid
      ? (area ?? { left: 0, right: this.ws.ds.cols, top: 0, bottom: lineCount(this.ws.ds) })
      : undefined
    if (this.ws.mode === 'cloud') {
      this.ws.cloudArea = scope
      void this.scene.show()
    }
    this.open(scope)
  }
  private points?: number[]
  private page = 0
  private size = 60
  private traceArea?: Bounds
  get tracing() {
    return !!this.traceArea
  }
  private stage: Stage | 'rejects' = 'parts'
  private solo = false
  private previous?: { stage: Stage | 'rejects'; solo: boolean }
  active = false
  measuring = false
  selected = 0
  get picking() {
    return !!this.points
  }
  private get scene() {
    return this.ws.scene!
  }
  private get current() {
    return this.refined.get(this.selected)?.part ?? this.result?.parts[this.selected - 1]
  }
  private get resolution() {
    return this.ws.ds.presets === 'demo' ? '示例分辨率' : '原始分辨率'
  }
  private get unit() {
    return this.axes.unit
  }
  private get axes() {
    return cloudAxes(this.ws.ds, this.ws.settings, this.ws.ruler.scaleValues)
  }
  private get initial() {
    return defaults(!!this.ws.grid, this.ws.ds.paired)
  }
  get hasOverlay() {
    return (
      this.active &&
      !this.measuring &&
      !this.task &&
      (this.picking || (this.stage === 'parts' && !!this.current))
    )
  }
  get caption() {
    if (this.measuring) return ''
    if (this.tracing && this.current)
      return (
        '区域 ' +
        partId(this.selected) +
        ' · ' +
        (this.refined.has(this.selected)
          ? this.resolution
          : this.scene.source!.step > 1
            ? '抽样位置'
            : '采样位置') +
        ' · ' +
        comma(this.current.count) +
        ' 点'
      )
    if (!this.active || this.task || this.picking || !this.result || this.stage === 'raw') return ''
    const r = this.result,
      p = this.current
    const source = this.scene.source
    const prefix =
      this.stage === 'parts' && this.refined.has(this.selected)
        ? this.resolution + ' · '
        : source?.step && source.step > 1
          ? '抽样 · '
          : ''
    if (this.stage === 'rejects') return prefix + '去噪对照 · 红色标记 ' + comma(r.removed) + ' 个剔除点'
    if (this.stage === 'clean') return prefix + '去噪 · 剔除 ' + comma(r.removed) + ' 点 · 原始坐标'
    if (this.stage === 'parts' && p)
      return (
        prefix +
        '区域 ' +
        partId(p.id) +
        (p.circle
          ? '   直径 ' + dimension(p.circle.diameter)
          : '   长 ' + dimension(p.length) + '   宽 ' + dimension(p.width)) +
        (r.datum ? '   ΔH ' + signed(p.height) : '   Z 跨度 ' + dimension(p.height)) +
        '   ' +
        this.unit +
        (p.source?.edge ? ' · 触及边界' : '')
      )
    return (
      prefix +
      (r.datum ? '基准校正 · 倾角 ' + fmt(r.datum.tilt, 2) + '°' : '空间聚类') +
      ' · ' +
      this.unit
    )
  }
  constructor(ws: Workspace) {
    this.ws = ws
    this.params = this.initial
    const { signal } = ws
    const click = (id: string, fn: () => void) => $(id).addEventListener('click', fn, { signal })
    click('process', () =>
      this.measuring ? ws.ruler.close() : this.active ? this.close() : this.open(),
    )
    click('processClose', () => this.close())
    click('processExport', () => this.save())
    click('processScale', () =>
      this.ws.ruler.calibrateCloud(btn('processScale'), () => {
        const q = {
          ...this.params,
          search: null,
          tolerance: null,
          radius: null,
          offset: null,
          fixed: undefined,
          rule: undefined,
        }
        this.invalidate()
        this.params = q
        if (this.scene.loaded) void this.run(q)
      }),
    )
    click('traceReturn', () => {
      if (this.traceArea) this.open(this.traceArea)
    })
    click('traceClose', () => this.clearTrace())
    signal.addEventListener(
      'abort',
      () => {
        this.clearTrace()
        this.close()
      },
      { once: true },
    )
  }
  clearTrace() {
    if (!this.traceArea) return
    this.traceArea = undefined
    $('traceBar').hidden = true
    const g = this.ws.grid!
    g.overlays.paint = undefined
    g.refresh()
  }
  open(area?: Bounds) {
    this.ws.slice?.close()
    if (this.ws.mode === 'cloud' && this.ws.measure?.active) this.ws.measure.show('none')
    closeDrawer()
    closeMenu()
    this.ws.ruler.close()
    if (this.ws.mode !== 'cloud') {
      this.ws.cloudArea = area ? { ...area } : undefined
      this.ws.setMode('cloud')
    }
    this.scene.raw()
    this.active = true
    this.scene.updateToggle()
    $('processing').hidden = false
    $('workspace').classList.add('processing')
    pressed(btn('process'), true)
    if (this.result && JSON.stringify(this.result.axes) !== JSON.stringify(this.axes)) {
      this.invalidate()
      this.params = {
        ...this.params,
        search: null,
        tolerance: null,
        radius: null,
        offset: null,
        fixed: undefined,
        rule: undefined,
      }
    }
    if (!this.scene.generating) this.ready()
    else this.pending()
  }
  // Keep the exact preview and its index mapping alive while using the ruler.
  beginMeasure() {
    if (!this.active) return
    if (this.task || this.picking || !this.scene.loaded || !this.scene.presentation) {
      this.close()
      return
    }
    this.measuring = true
    $('processing').hidden = true
    $('workspace').classList.remove('processing')
  }
  endMeasure() {
    if (!this.measuring) return
    this.measuring = false
    if (!this.active || this.ws.signal.aborted) return
    $('processing').hidden = false
    $('workspace').classList.add('processing')
    this.scene.drawMeasures()
  }
  close() {
    if (!this.active) return
    if (this.ownsDrawer()) closeDrawer()
    this.active = false
    this.scene.updateToggle()
    if (this.measuring) this.ws.ruler.close()
    this.task?.abort()
    this.task = undefined
    this.leavePicks()
    if (!this.ws.signal.aborted) this.scene.present()
    $('processing').hidden = true
    $('workspace').classList.remove('processing')
    pressed(btn('process'), false)
    $('processBody').replaceChildren()
    $('sceneMeasure').hidden = true
  }
  private ownsDrawer() {
    return onDrawer(btn('processScale')) || (!!$('processOptions') && onDrawer(btn('processOptions')))
  }
  private invalidate() {
    this.refined.clear()
    this.task?.abort()
    this.task = undefined
    this.result = undefined
    this.params = { ...this.params, anchors: [] }
    this.solo = false
    this.page = 0
    this.selected = 0
    if (this.active) this.leavePicks()
  }
  loading() {
    if (this.measuring) this.ws.ruler.close()
    if (this.active && this.ownsDrawer()) closeDrawer()
    this.invalidate()
    if (this.active) this.pending()
  }
  ready() {
    if (!this.active) return
    if (!this.scene.loaded) {
      this.idle('当前点云不可用')
      return
    }
    if (this.result) {
      this.render()
      this.present()
    } else if (!this.task) void this.run(this.params)
  }
  private header(loading: boolean) {
    $('processScale').textContent =
      this.unit === 'mm' ? '标定 · mm' : this.unit === '相对单位' ? '标定' : '原始单位'
    btn('processScale').disabled = loading || this.picking
    $('processExport').hidden = loading || this.picking || !this.result?.parts.length
    $('processing').setAttribute('aria-busy', String(loading))
  }
  private pending() {
    this.header(true)
    $('processBody').innerHTML = '<div class="reviewState">等待点云…</div>'
  }
  private idle(reason: string) {
    this.header(false)
    $('processBody').innerHTML =
      `<div class="reviewState"><span id="processMessage"></span>${this.scene.loaded ? '<button id="processOptions">参数</button><button class="solid" id="processAgain">开始处理</button>' : ''}</div>`
    $('processMessage').textContent = reason
    if ($('processAgain')) {
      $('processOptions').onclick = () => this.configure()
      $('processAgain').onclick = () => void this.run(this.params)
    }
  }
  private configure() {
    options(
      btn('processOptions'),
      this.params,
      this.initial,
      this.result,
      !!this.ws.grid,
      this.unit,
      q => void this.run(q),
    )
  }
  private async run(q: Parameters) {
    if (!this.active || !this.scene.loaded || !this.scene.source) return
    if (q.fixed && JSON.stringify(this.axes) !== this.fixedAxes) {
      q = { ...q, fixed: undefined }
      toast('坐标比例已改变，已清除固定基准')
    }
    this.task?.abort()
    const token = (this.task = new AbortController())
    this.leavePicks()
    this.header(true)
    this.scene.present()
    $('processBody').innerHTML =
      `<div class="reviewState"><progress max="100" value="0" id="processProgress" aria-label="处理进度"></progress><span id="processCount">建立邻域</span><button id="processCancel">取消</button></div>`
    $('processCancel').onclick = () => this.cancel()
    const { origin, step, xyz } = this.scene.source
    const grid = origin ? { origin, step, area: this.scene.scope } : undefined
    try {
      const result = await this.ws.client.call(
        'process',
        { xyz, grid, params: q, axes: this.axes },
        token.signal,
        n => {
          $<HTMLProgressElement>('processProgress').value = n
          $('processCount').textContent =
            (n < 20 ? '建立邻域' : n < 48 ? '去噪' : n < 62 ? '校正' : n < 90 ? '分割' : '提取尺寸') +
            ' · ' +
            n +
            '%'
        },
      )
      if (token.signal.aborted) return
      this.task = undefined
      this.params = q
      this.result = result
      this.refined.clear()
      this.stage = result.parts.length ? 'parts' : result.datum ? 'level' : 'clean'
      this.selected = result.parts[0]?.id ?? 0
      this.solo = false
      this.page = 0
      this.render()
      this.present()
    } catch (e) {
      if (token.signal.aborted || aborted(e)) return
      this.task = undefined
      if (this.result) {
        this.render()
        this.present()
        toast(message(e))
      } else this.idle(message(e))
    }
  }
  private async refine() {
    const r = this.result,
      c = this.scene.source,
      p = r?.parts[this.selected - 1]
    if (!r || !c || !p || this.task || !this.scene.loaded) return
    const token = (this.task = new AbortController())
    this.header(true)
    this.scene.drawMeasures()
    $('processBody').innerHTML =
      `<div class="reviewState"><progress max="100" value="0" id="processProgress" aria-label="复测进度"></progress><span id="processCount">读取原始点</span><button id="processCancel">取消</button></div>`
    $('processCancel').onclick = () => this.cancel()
    try {
      const job = refineJob(c, this.scene.scope, r, this.params, this.ws.settings, p)
      const raw = await this.ws.client.call('refine', job, token.signal, n => {
        $<HTMLProgressElement>('processProgress').value = n
        $('processCount').textContent =
          (n < 20 ? '读取原始点' : this.resolution + '复测') + ' · ' + n + '%'
      })
      if (token.signal.aborted || !this.scene.loaded || this.result !== r) return
      this.refined.set(p.id, raw)
    } catch (e) {
      if (!aborted(e)) toast(message(e))
    } finally {
      if (this.task === token) {
        this.task = undefined
        this.render()
        this.scene.drawMeasures()
        document.querySelector('[data-part="' + p.id + '"]')?.scrollIntoView({ block: 'nearest' })
      }
    }
  }
  private cancel() {
    this.task?.abort()
    this.task = undefined
    if (this.result) {
      this.render()
      this.present()
    } else this.idle('已取消')
  }
  escape() {
    if (this.measuring) this.ws.ruler.close()
    else if (this.picking) {
      this.leavePicks()
      this.render()
      this.present()
    } else if (this.task) this.cancel()
    else this.close()
  }
  private present() {
    const r = this.result,
      c = this.scene.source
    if (!this.active || !r || !c || !this.scene.loaded) return
    if (this.stage === 'raw') {
      this.scene.present()
      return
    }
    const old = this.scene.presentation
    const isolated = this.stage === 'parts' && this.solo ? this.selected : 0
    const v =
      old && r === old.result && this.stage === old.stage && isolated === old.isolated
        ? old
        : preview(c, r, this.stage, isolated, this.ws.ds, this.ws.settings)
    this.scene.present(v)
  }

  private render() {
    const r = this.result!,
      d = r.datum,
      objects = r.settings.direction === 'objects'
    this.header(false)
    const tabs = (Object.keys(stages) as Stage[])
      .map(key => {
        const disabled = (key === 'level' && !d) || (key === 'parts' && !r.parts.length)
        return `<button data-stage="${key}" aria-pressed="${this.stage === key}" ${disabled ? 'disabled' : ''}>${stages[key]}</button>`
      })
      .join('')
    const ratio = d ? d.support / d.total : 0
    const note =
      !objects && !d
        ? '未找到稳定基准面，可手动取点或改用空间聚类。'
        : d && d.source !== 'manual' && ratio < 0.25
          ? '基准面覆盖率低，请复核选面。'
          : d?.source === 'manual' && d.rms > r.settings.tolerance
            ? '测点偏离基准面，请复核选点。'
            : ''
    const base = d ? `<b>${fmt(d.tilt, 2)}°</b><span>${percent(ratio)}</span>` : ''
    const level = d?.source === 'fixed' ? '固定基准' : d?.source === 'manual' ? '手选基准' : '自动基准'
    const partial = r.omitted
      ? `<p class="partNote">另有 ${comma(r.omitted)} 个区域超出显示和导出上限。</p>`
      : ''
    const g = evaluateParts(r, this.scene.source!.step, this.refined)
    const review =
      g && r.rule
        ? `<div class="processLine" id="partVerdict"><span>${dimensions[r.rule.metric]} · ${r.rule.low ?? '不限'} – ${r.rule.high ?? '不限'} ${g.unit}</span>
      <button id="partIssue" class="${g.incomplete ? 'warn' : g.failed.length ? 'over' : 'ok'}" ${g.failed[0] ? '' : 'disabled'}>${g.incomplete || g.verdict}${g.failed.length && r.rule.metric !== 'count' ? ' · ' + g.failed.length : ''}</button></div>`
        : ''
    $('processBody').innerHTML = `<div class="processSummary">
      <div id="stageTabs" role="group" aria-label="查看处理阶段">${tabs}</div>
      <div class="processLine">${r.removed ? `<button id="inspectNoise" aria-pressed="${this.stage === 'rejects'}" title="查看剔除点" aria-label="查看剔除点">剔除 ${comma(r.removed)} 点 ${icon('eye')}</button>` : '<span>' + (r.settings.neighbors ? '剔除 0 点' : '未启用去噪') + '</span>'}<button id="processOptions" title="调整处理参数">${icon('tune')}参数</button></div>
      <div class="processLine" ${objects ? 'hidden' : ''}><span id="planeSummary" title="倾角与基准内点比例">${level} ${base}</span><button id="pickDatum" title="在去噪点云中选取基准点">${icon('locate')}取点</button></div>
      ${note ? `<p class="partNote">${note}</p>` : ''}
    ${review}</div>${partial}
    ${
      r.parts.length
        ? `<div class="partHeader"><span>区域 · ${comma(r.parts.length)}</span><span>长 × 宽</span><span>${d ? 'ΔH' : 'Z 跨度'}</span></div>
    <div id="partList"></div><div id="partDetails"></div>`
        : d || objects
          ? '<div class="noParts">没有达到阈值的区域</div>'
          : ''
    }`
    for (const t of all('[data-stage]'))
      t.onclick = () => {
        this.stage = t.dataset.stage as Stage
        this.solo = false
        this.sync()
        this.present()
      }
    $('processOptions').onclick = () => this.configure()
    if (g?.failed[0]) {
      $('partIssue').onclick = () => {
        const id = g.failed[(g.failed.indexOf(this.selected) + 1) % g.failed.length]
        this.select(id)
      }
    }
    $('pickDatum').onclick = () => this.beginPicks()
    if ($('inspectNoise'))
      $('inspectNoise').onclick = () => {
        this.stage = this.stage === 'rejects' ? 'clean' : 'rejects'
        this.solo = false
        this.sync()
        this.present()
      }
    if (r.parts.length) {
      this.rows()
      this.sync()
    }
  }
  private rows() {
    const allParts = this.result!.parts,
      start = this.page * this.size
    const list = $('partList')
    list.innerHTML =
      (start ? '<button id="partPrev">上一页</button>' : '') +
      allParts
        .slice(start, start + this.size)
        .map(p => this.refined.get(p.id)?.part ?? p)
        .map(
          p => `<button class="partRow" data-part="${p.id}" aria-pressed="false" aria-label="区域 ${p.id}，长 ${dimension(p.length)}，宽 ${dimension(p.width)}，${this.result!.datum ? '高度差' : 'Z 跨度'} ${dimension(p.height)}">
      <span><b style="background:rgb(${tint(p.id).join(',')})"></b>${partId(p.id)}${this.refined.has(p.id) ? '<small title="' + this.resolution + '">复测</small>' : ''}</span>
      <span>${dimension(p.length)} × ${dimension(p.width)}</span>
      <span>${this.result!.datum ? signed(p.height) : dimension(p.height)}</span></button>`,
        )
        .join('') +
      (start + this.size < allParts.length ? '<button id="partNext">下一页</button>' : '')
    list.scrollTop = 0
    for (const el of all('[data-part]', list)) el.onclick = () => this.select(Number(el.dataset.part))
    if ($('partPrev'))
      $('partPrev').onclick = () => {
        this.page--
        this.rows()
        this.sync()
      }
    if ($('partNext'))
      $('partNext').onclick = () => {
        this.page++
        this.rows()
        this.sync()
      }
  }
  private sync() {
    if ($('inspectNoise')) pressed(btn('inspectNoise'), this.stage === 'rejects')
    for (const el of all('[data-stage]'))
      pressed(el, el.dataset.stage === (this.stage === 'rejects' ? 'clean' : this.stage))
    const box = $('partDetails')
    if (!box) return
    const p = this.current
    for (const el of all('[data-part]')) {
      const chosen = !!p && this.stage === 'parts' && Number(el.dataset.part) === p.id
      pressed(el, chosen)
    }
    if (!p || this.stage !== 'parts') {
      box.hidden = true
      box.replaceChildren()
      return
    }
    const expanded = $<HTMLDetailsElement>('partMore')?.open
    box.hidden = false
    const r = this.result!,
      a = p.source
    const raw = this.refined.get(p.id),
      base = r.parts[p.id - 1]
    const caution = [
      a?.edge ? '触及范围边界' : '',
      raw?.missingLines ? '有缺行' : '',
      raw?.foreign ? '与相邻区域合并' : '',
      raw?.fragments ? '分裂后取主区域' : '',
    ].filter(Boolean)
    const edge = caution.length ? caution.join('、') + '，请复核尺寸。' : ''
    const line = raw?.peak.line ?? this.scene.source!.origin?.[2 * p.peak + 1],
      col = raw?.peak.col ?? this.scene.source!.origin?.[2 * p.peak]
    const record = line != null ? recordAt(this.ws.ds, line, this.ws.settings.offset) : undefined
    const src = record
      ? field('极值位置', '帧 ' + record.frame + ' · 行 ' + record.row + ' · 列 ' + col)
      : field('极值点索引', comma(raw?.peak.index ?? inputPoint(this.scene.source!, p.peak)))
    const original =
      this.scene.source!.step > 1
        ? raw
          ? `<div class="refineLine"><strong>${this.resolution}</strong><button id="refineUndo" title="恢复此区域的抽样测量值">恢复抽样</button></div>`
          : `<div class="refineLine"><span>抽样 ×${this.scene.source!.step}</span><button id="refinePart">${icon('locate')}${this.resolution}复测</button></div>`
        : ''
    box.innerHTML = `<div class="partActions">
      <strong>${partId(p.id)}</strong>
      <span>${comma(p.count)} 点</span>
      <button id="isolatePart" aria-pressed="${this.solo}">${this.solo ? '显示全部' : '单独显示'}</button>
      ${a ? tool('goPart', '回到极值点的原始位置', 'locate') : ''}</div>
      ${original}
      ${edge ? `<p class="partNote">${edge}</p>` : ''}
      <details id="partMore" ${expanded ? 'open' : ''}><summary>区域详情</summary><dl>
      ${field('凸包面积', fmt(p.area, 3) + (this.unit === 'mm' ? ' mm²' : ' 平方单位'))}
      ${p.circle ? field('轮廓直径', fmt(p.circle.diameter, 3)) + field('圆拟合 RMS', fmt(p.circle.rms, 4)) : field('长边方向', fmt(p.angle, 2) + '°')}
      ${field(r.datum ? '法向范围' : 'Z 范围', dimension(p.low) + ' ～ ' + dimension(p.high))}
      ${p.trimmedHeight != null ? field(r.datum ? '去最远 5% 后的 ΔH' : '两端各去 5% 后的跨度', r.datum ? signed(p.trimmedHeight) : dimension(p.trimmedHeight)) : ''}
      ${field('均值', fmt(p.mean, 3))}
      ${a ? field('行范围', comma(a.first) + ' ～ ' + comma(a.last)) + field('列范围', a.left + ' ～ ' + a.right) : ''}
      ${src}${field('提取方式', directions[r.settings.direction])}
      ${
        raw
          ? field('原始输入点', comma(raw.input)) +
            field('匹配抽样点', comma(raw.matched) + ' / ' + comma(base.count)) +
            field('抽样长 × 宽', dimension(base.length) + ' × ' + dimension(base.width)) +
            field(r.datum ? '抽样 ΔH' : '抽样 Z 跨度', dimension(base.height)) +
            (raw.fragments ? field('其他分区', comma(raw.fragments)) : '') +
            (raw.foreign ? field('并入其他区域抽样点', comma(raw.foreign)) : '') +
            (raw.missingLines ? field('缺失行', comma(raw.missingLines)) : '')
          : ''
      }
      </dl></details>`
    if ($('refinePart')) $('refinePart').onclick = () => void this.refine()
    if ($('refineUndo'))
      $('refineUndo').onclick = () => {
        this.refined.delete(p.id)
        this.rows()
        this.sync()
        this.scene.drawMeasures()
      }
    $('isolatePart').onclick = () => {
      this.solo = !this.solo
      this.sync()
      this.present()
    }
    if (a)
      $('goPart').onclick = () => {
        const cloud = this.scene.source!,
          area = this.scene.scope
        this.ws.setMode(this.ws.ds.defaults.image ? 'compare' : 'height')
        this.traceArea = area
        const g = this.ws.grid!
        g.overlays.paint = raw
          ? sourceOverlay(originalMembers(raw), col!, line!, p.id, 1)
          : traceOverlay(cloud, r, p)
        g.go(line!, col!, false)
        framePart(g.view, p)
        $('traceBar').hidden = false
        $('traceReturn').querySelector('span')!.textContent = '返回分区 ' + partId(p.id)
        g.refresh()
      }
    $('partMore').ontoggle = () => {
      if ($<HTMLDetailsElement>('partMore')?.open && !box.hidden)
        $('partMore').scrollIntoView({ block: 'nearest' })
    }
  }
  private select(id: number) {
    if (!this.result?.parts[id - 1]) return
    const change = Math.floor((id - 1) / this.size)
    if (this.page !== change) {
      this.page = change
      this.rows()
    }
    this.stage = 'parts'
    this.selected = id
    this.sync()
    this.present()
    this.scene.focusPart(id)
    document.querySelector('[data-part="' + id + '"]')?.scrollIntoView({ block: 'nearest' })
  }
  pick(index: number) {
    if (!this.active || this.task || !this.result) return
    if (this.picking) {
      if (index < 0) {
        toast('未选中基准点')
        return
      }
      if (this.points!.includes(index)) return
      if (this.points!.length >= 64) {
        toast('最多选择 64 个基准点')
        return
      }
      this.points!.push(index)
      this.updatePicks()
      return
    }
    if (index < 0 || !this.scene.presentation || this.stage === 'clean' || this.stage === 'rejects')
      return
    const id = this.result.labels[this.scene.presentation.ids[index]]
    if (id > 0) this.select(id)
    else if (!this.solo && this.stage === 'parts') {
      this.selected = 0
      this.sync()
      this.present()
    }
  }

  private beginPicks() {
    this.previous = { stage: this.stage, solo: this.solo }
    this.solo = false
    this.stage = 'clean'
    this.points = []
    this.header(false)
    $('scene').classList.add('anchoring')
    $('processBody').innerHTML = `<div class="basePick">
    <div><strong>取基准点</strong><span id="pickCount"></span>${tool('pickUndo', '撤销一点 (Backspace)', 'undo')}</div>
    <p id="pickStatus"></p>
    <div><button id="pickAuto">自动拟合</button><button id="pickCancel">取消</button><button class="solid" id="pickApply">应用</button></div>
    </div>`
    $('pickUndo').onclick = () => this.undo()
    $('pickCancel').onclick = () => this.escape()
    $('pickAuto').onclick = () => void this.run({ ...this.params, anchors: [], fixed: undefined })
    $('pickApply').onclick = () => {
      const anchors = this.points!.map(i => this.scene.presentation!.ids[i])
      void this.run({ ...this.params, anchors, fixed: undefined })
    }
    this.present()
    this.updatePicks()
  }
  undo() {
    if (this.points) {
      this.points.pop()
      this.updatePicks()
    }
  }
  private updatePicks() {
    const points = this.points!
    $('pickCount').textContent = points.length + ' 点'
    btn('pickUndo').disabled = !points.length
    btn('pickApply').disabled = true
    let hint = '点选同一平面上至少三个不共线的点。'
    if (points.length >= 3) {
      const axes = this.axes,
        p = this.scene.presentation!.cloud.xyz
      try {
        const fit = fitPlane(
          points.map(i => ({
            x: p[i * 3] * axes.x,
            y: p[i * 3 + 1] * axes.y,
            z: p[i * 3 + 2] * axes.z,
          })),
        )
        hint =
          '倾角 ' +
          fmt((Math.acos(Math.min(1, Math.abs(fit.normal.z))) * 180) / Math.PI, 2) +
          '° · RMS ' +
          fmt(fit.rms, 4) +
          ' ' +
          axes.unit
        btn('pickApply').disabled = false
      } catch (e) {
        hint = message(e)
      }
    }
    $('pickStatus').textContent = hint
    this.scene.drawMeasures()
  }
  private leavePicks() {
    if (this.previous) {
      this.stage = this.previous.stage
      this.solo = this.previous.solo
    }
    this.previous = undefined
    this.points = undefined
    $('scene').classList.remove('anchoring')
  }
  draw(ctx: CanvasRenderingContext2D, cam: Camera, pose: Pose) {
    if (this.points)
      paintMarks(
        ctx,
        'plane',
        this.points.map(i => cam.project(i, pose)),
      )
    else if (this.current && this.scene.presentation && this.stage === 'parts')
      dimensionBox(ctx, this.scene.presentation, this.current, cam, pose)
  }
  save() {
    const r = this.result,
      source = this.scene.source
    if (!this.active || this.task || !r || !source || !this.scene.loaded || !r.parts.length) return
    const csv = partsCSV(
      r,
      {
        ds: this.ws.ds,
        settings: this.ws.settings,
        source,
        area: this.scene.scope,
      },
      this.refined,
    )
    download(
      new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }),
      this.ws.baseName + '-regions.csv',
    )
  }
}

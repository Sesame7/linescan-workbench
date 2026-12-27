import { check, lineCount, message, type Dataset, type Scalar, type Bounds } from './model.ts'
import { lineLabel } from './locale.ts'
import { referenceField, bindReference } from './contour-form.ts'
import { maxRadius } from './locate.ts'
import { contourLabel, contourScale, type Contour } from './contour.ts'
import { $, all, btn, icon, input } from './ui.ts'
import {
  fieldsFor,
  metricsFor,
  zoneMetric,
  profileInfo,
  checkRule,
  checkSpec,
  seriesTools,
  pairedBands,
  usesFlanks,
  levelLabel,
  type Rule,
  type SweepSpec,
  type SeriesTool,
} from './series.ts'
import type { Scale } from './scale.ts'

export interface Selection {
  spec: SweepSpec
  rule: Rule
}
const select = (id: string) => $<HTMLSelectElement>(id)
const option = (id: string, label: string) => `<option value="${id}">${label}</option>`
const number = (id: string, label: string, value: number | null, max: number, integer = true) =>
  `<input aria-label="${label}" id="${id}" type="number" ${integer ? 'required min="0" step="1"' : id === 'sMinValid' ? 'required min="0" step="any"' : 'step="any" placeholder="不限"'} max="${max}" value="${value ?? ''}">`
const pair = (a: string, b: string) => `<div class="sPair">${a}<span>–</span>${b}</div>`
const metricText = (m: { name: string; unit: string }) => m.name + (m.unit ? ' · ' + m.unit : '')

export function defaultRule(ds: Dataset, spec: SweepSpec, scale: Scale): Rule {
  const fields = fieldsFor(ds, spec.channel, spec.tool, scale)
  return {
    metric: spec.tool === 'difference' ? 'delta' : fields[0].id,
    low: null,
    high: null,
    minValid: 80,
    consecutive: 1,
  }
}
export function demoSelection(straight: boolean): Selection {
  return {
    spec: {
      channel: 'height',
      tool: 'groove',
      pins: [140, 276],
      start: straight ? 466 : 441,
      end: straight ? 983 : 1008,
    },
    rule: { metric: 'width', low: 7.9, high: 8.1, consecutive: 3, minValid: 100 },
  }
}

interface FormActions {
  changed: (s: Selection) => void
  source: (channel: Scalar) => void
  demo: (straight: boolean) => void
  run: () => void
  save: () => void
  teach: (pins: number[], channel: Scalar) => number[]
  reference: (pins: number[]) => Contour
  median: (box: Bounds) => Promise<Contour>
  back?: () => void
}
export function seriesForm(
  ds: Dataset,
  scale: Scale,
  initial: Selection,
  compare: boolean,
  demo: boolean,
  actions: FormActions,
) {
  const { spec, rule } = initial
  const lines = lineCount(ds)
  let pattern = spec.tracking?.pattern
  let reference = spec.contour
  const col = (k: number) =>
    number(
      'sp' + k,
      ['起始列', '结束列', '平台 B 起始列', '平台 B 结束列'][k],
      spec.pins[k] ?? 0,
      ds.cols - 1,
    )
  const body = $('seriesBody')
  body.innerHTML = `<form id="seriesForm" novalidate>
    ${demo ? '<div id="sExample"><span>示例</span><button type="button" id="sEnds">含圆角</button><button type="button" id="sMiddle">仅直段</button></div>' : ''}
    <div class="sBlock">
      <div class="sTools">
      ${compare ? '<select aria-label="通道" id="sChannel"><option value="height">高度</option><option value="image">灰度</option></select>' : ''}
      <select aria-label="连续测量类型" id="sTool"></select>
      </div>
      <div class="sGroup"><span id="sColTitle">列</span>${pair(col(0), col(1))}</div>
      <div class="sGroup" id="sPlateau"><span id="sSecondTitle">平台 B</span>${pair(col(2), col(3))}</div>
      ${referenceField}
      <div id="sSeam" class="sInset" hidden>
        <div class="sGroup"><span>凸起</span><select id="sSign" aria-label="凸起方向"><option value="1">数值增大</option><option value="-1">数值减小</option></select></div>
        <label class="sGroup"><span id="sLevelLabel"></span><span id="sLiftField"><input id="sLift" type="number" min="0" required step="any" value="${spec.seam?.level ?? 0.1}">mm</span></label>
      </div>
      <div id="sEdges" class="sInset" hidden>
        <div class="sGroup"><span>目标</span><select id="sPolarity" aria-label="边缘极性"><option value="light">亮带 / 凸起</option><option value="dark">暗带 / 凹槽</option></select></div>
        <div class="sChecks">
          <label>阈值 · 原值<input aria-label="原值阈值" type="number" step="any" placeholder="自动" id="sLevel" value="${spec.edges?.level ?? ''}"></label>
          <label>最小对比度<input aria-label="最小对比度" type="number" step="any" min="0" required id="sContrast" value="${spec.edges?.contrast ?? 0}"></label>
        </div>
      </div>
      <div class="sGroup"><span>扫描行</span>${pair(number('sFirst', '起始扫描行', spec.start, lines - 1), number('sLast', '结束扫描行', spec.end - 1, lines - 1))}</div>
      <div class="sRange"><span id="sCount"></span><button type="button" id="sWhole">全部行</button></div>
      <details id="sTracking" ${pattern ? 'open' : ''}><summary>横向跟踪</summary>
        <div class="sInset">
          <div class="sChecks">
            <label>搜索半径 · 列${number('sRadius', '搜索半径', spec.tracking?.radius ?? 12, maxRadius)}</label>
            <label>匹配度 ≥ %<input aria-label="最低匹配度" id="sScore" type="number" min="10" max="100" step="any" required value="${spec.tracking ? Number((100 * spec.tracking.minimum).toFixed(9)) : 90}"></label>
          </div>
          <div class="sActions"><button id="sLearn" type="button"></button><button id="sForget" type="button">停用</button></div>
        </div>
      </details>
    </div>
    <div class="sBlock">
      <div class="sGroup"><span>指标</span><select aria-label="判定指标" id="sMetric"></select></div>
      <div class="sGroup" id="sLimits"><span>限值</span>${pair(number('sLow', '下限', rule.low, Number.MAX_VALUE, false), number('sHigh', '上限', rule.high, Number.MAX_VALUE, false))}</div>
      <div class="sChecks">
        <label id="sRunLength" title="同一方向越过限值至少连续多少行">连续行数${number('sConsecutive', '最少连续超限行数', rule.consecutive, 2000000)}</label>
        <label id="sTolerance" hidden>公差带宽 · mm${number('sBandWidth', '公差带宽', zoneMetric(rule.metric) && rule.high !== null ? rule.high * 2 : null, Number.MAX_VALUE, false)}</label>
        <label title="台阶取两段中较低的有效率">有效率 ≥ %${number('sMinValid', '最低有效率 (%)', rule.minValid, 100, false)}</label>
      </div>
    </div>
    <p id="sError" class="danger" role="alert" hidden></p>
    <div class="sButtons"><button id="sSave" type="button">保存方案</button><button type="submit" id="sStart" class="solid">开始测量</button></div>
    ${actions.back ? '<button id="sBack" type="button">返回结果</button>' : ''}
    </form>`
  const form = $<HTMLFormElement>('seriesForm')
  select('sPolarity').value = spec.edges?.polarity ?? (demo ? 'dark' : 'light')
  select('sSign').value = String(spec.seam?.sign ?? (ds.paired ? -1 : 1))
  select('sCenter').value = reference?.center ? 'median' : 'fixed'
  const channel = () => (compare ? (select('sChannel').value as Scalar) : spec.channel)
  const tool = () => select('sTool').value as SeriesTool
  const first = input('sFirst'),
    last = input('sLast')
  const fields = () => fieldsFor(ds, channel(), tool(), scale)
  function tools(key: SeriesTool) {
    const numeric = profileInfo(ds, channel()).numeric
    const keys = (Object.keys(seriesTools) as SeriesTool[]).filter(k =>
      usesFlanks(k)
        ? numeric && channel() === 'height' && ds.cols >= 8
        : k === 'contour'
          ? numeric && channel() === 'height' && ds.cols >= 3
          : numeric || (k !== 'profileLine' && k !== 'arc'),
    )
    select('sTool').innerHTML = keys.map(k => option(k, seriesTools[k])).join('')
    select('sTool').value = keys.includes(key) ? key : 'band'
  }
  function metrics(key?: string) {
    const choices = metricsFor(fields())
    select('sMetric').innerHTML = choices.map(m => option(m.id, metricText(m))).join('')
    select('sMetric').value = key ?? (tool() === 'difference' ? 'delta' : choices[0].id)
    const step = pairedBands(tool())
    const seam = usesFlanks(tool())
    const edge = tool() === 'edges'
    $('sEdges').hidden = !edge
    input('sLevel').disabled = input('sContrast').disabled = !edge
    $('sContour').hidden = tool() !== 'contour'
    $('sPlateau').hidden = !step
    $('sColTitle').textContent = seam ? '左基面' : step ? '平台 A' : '列'
    $('sSecondTitle').textContent = seam ? '右基面' : '平台 B'
    $('sSeam').hidden = input('sLift').disabled = !seam
    $('sLevelLabel').textContent = levelLabel(tool())
    input('sLift').setAttribute('aria-label', levelLabel(tool()))
    input('sp2').disabled = input('sp3').disabled = !step
    if (!key) clearLimits()
  }
  const clearLimits = () => {
    input('sBandWidth').value = input('sLow').value = input('sHigh').value = ''
  }
  const pins = () =>
    Array.from({ length: pairedBands(tool()) ? 4 : 2 }, (_, k) => input('sp' + k).valueAsNumber)
  const limit = (id: string) => (input(id).value === '' ? null : input(id).valueAsNumber)
  const syncTracking = () => {
    const zone = zoneMetric(select('sMetric').value)
    $('sLimits').hidden = $('sRunLength').hidden = zone
    input('sLow').disabled = input('sHigh').disabled = input('sConsecutive').disabled = zone
    $('sTolerance').hidden = input('sBandWidth').disabled = !zone
    const supported =
      tool() !== 'edges' && ds.cols > 5 && (tool() !== 'contour' || reference?.axis === 'column')
    $('sTracking').hidden = !supported
    $('sRefInfo').hidden = !reference
    $('sRefInfo').textContent = reference ? contourLabel(reference) : ''
    const on = !!pattern && supported
    input('sRadius').disabled = input('sScore').disabled = !on
    $('sLearn').textContent = on ? '重新记录轮廓' : '用当前剖面跟踪'
    $('sForget').hidden = !on
    $('sTracking').querySelector('summary')!.textContent = on ? '横向跟踪 · 已启用' : '横向跟踪'
  }
  function read(preview = false): Selection {
    for (const el of all<HTMLInputElement>('input', form)) {
      if (el.disabled) continue
      check(!el.validity.badInput && el.validity.valid, el.getAttribute('aria-label') + '无效')
    }
    const spec: SweepSpec = {
      channel: channel(),
      tool: tool(),
      pins: pins(),
      start: first.valueAsNumber,
      end: last.valueAsNumber + 1,
    }
    if (usesFlanks(spec.tool))
      spec.seam = { sign: select('sSign').value === '1' ? 1 : -1, level: input('sLift').valueAsNumber }
    if (spec.tool === 'contour' && reference) {
      spec.contour = { ...reference, center: select('sCenter').value === 'median' }
      contourScale(spec.contour, !!(ds.axis || ds.paired), scale)
    }
    if (spec.tool === 'edges') {
      spec.edges = {
        polarity: select('sPolarity').value === 'light' ? 'light' : 'dark',
        level: limit('sLevel'),
        contrast: input('sContrast').valueAsNumber,
      }
    } else if (pattern && !$('sTracking').hidden) {
      spec.tracking = {
        pattern,
        radius: input('sRadius').valueAsNumber,
        minimum: input('sScore').valueAsNumber / 100,
      }
    }
    const metric = select('sMetric').value
    const zone = zoneMetric(metric)
    const width = limit('sBandWidth')
    if (zone && width !== null) check(width >= 0 && (!width || width / 2 > 0), '公差带宽无效')
    const rule: Rule = {
      metric,
      low: zone ? (width === null ? null : -width / 2) : limit('sLow'),
      high: zone ? (width === null ? null : width / 2) : limit('sHigh'),
      consecutive: zone ? 1 : input('sConsecutive').valueAsNumber,
      minValid: input('sMinValid').valueAsNumber,
    }
    if (!preview || spec.tool !== 'contour' || spec.contour) checkSpec(ds, spec)
    checkRule(rule, fields())
    return { spec, rule }
  }
  const error = (s: string) => {
    $('sError').hidden = !s
    $('sError').textContent = s
  }
  function update() {
    syncTracking()
    const n = last.valueAsNumber - first.valueAsNumber + 1
    const whole = n === lines && first.valueAsNumber === 0
    $('sWhole').hidden = whole
    $('sCount').textContent =
      n > 0 && n <= lines ? (whole ? '全部 · ' : '') + lineLabel(n.toLocaleString('en-US')) : ''
    error('')
    try {
      actions.changed(read(true))
    } catch {
      /* incomplete edits are checked again on submission */
    }
  }
  const resetTracking = () => {
    const enabled = !!pattern
    pattern = undefined
    update()
    if (enabled) error('测点已变动，跟踪已停用')
  }
  const setReference = (v: Contour) => {
    contourScale(v, !!(ds.axis || ds.paired), scale)
    reference = v
    if (v.axis !== 'column') pattern = undefined
    update()
    read()
  }
  bindReference({
    current: () => actions.reference(pins()),
    median: actions.median,
    accept: setReference,
    error,
    range: () => ({
      left: Math.min(...pins()),
      right: Math.max(...pins()) + 1,
      top: first.valueAsNumber,
      bottom: last.valueAsNumber + 1,
    }),
  })
  select('sCenter').onchange = update
  $('sLearn').onclick = () => {
    try {
      check(Math.max(...pins()) - Math.min(...pins()) + 1 < ds.cols, '请为跟踪留出横向余量')
      pattern = actions.teach(pins(), channel())
      update()
    } catch (e) {
      error(message(e))
    }
  }
  $('sForget').onclick = () => {
    pattern = undefined
    update()
  }
  select('sPolarity').onchange = update
  select('sSign').onchange = update
  if (compare) {
    const c = select('sChannel')
    c.value = spec.channel
    c.onchange = () => {
      tools(tool())
      metrics()
      target = 0
      actions.source(channel())
      resetTracking()
    }
  }
  tools(spec.tool)
  metrics(rule.metric)
  select('sMetric').onchange = () => {
    clearLimits()
    update()
  }
  select('sTool').onchange = () => {
    if (pairedBands(tool()) && input('sp2').value === input('sp3').value) {
      const [a, b] = pins()
      const seam = usesFlanks(tool()),
        whole = seam && Math.abs(a - b) < 7
      const l = whole ? 0 : Math.min(a, b),
        h = whole ? ds.cols - 1 : Math.max(a, b),
        n = Math.max(seam ? 2 : 1, Math.floor((h - l) / (seam ? 6 : 4)))
      const next = h - l >= 3 ? [l, l + n, h - n, h] : [0, 1, ds.cols - 2, ds.cols - 1]
      next.forEach((v, k) => (input('sp' + k).value = String(v)))
    }
    metrics()
    target = 0
    resetTracking()
  }
  let target = 0
  for (let i = 0; i < 4; i++)
    input('sp' + i).onfocus = () => {
      target = i
    }
  form.oninput = e => {
    if (e.target instanceof HTMLInputElement) {
      if (/^sp[0-3]$/.test(e.target.id)) resetTracking()
      else update()
    }
  }
  form.onsubmit = e => {
    e.preventDefault()
    actions.run()
  }
  btn('sWhole').onclick = () => {
    first.value = '0'
    last.value = String(lines - 1)
    update()
  }
  btn('sSave').onclick = actions.save
  if (demo) {
    btn('sEnds').onclick = () => actions.demo(false)
    btn('sMiddle').onclick = () => actions.demo(true)
  }
  if (actions.back) btn('sBack').onclick = actions.back
  update()
  return {
    read,
    error,
    pick: (i: number, replace?: number) => {
      input('sp' + (replace ?? target)).value = String(i)
      if (replace === undefined) target = (target + 1) % (pairedBands(tool()) ? 4 : 2)
      resetTracking()
    },
  }
}
export const adjustButton = () =>
  `<button id="sEdit" title="调整范围与判定条件">${icon('tune')}调整</button>`

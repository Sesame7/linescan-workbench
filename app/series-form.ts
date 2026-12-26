import { check, lineCount, type Dataset, type Scalar } from './model.ts'
import { $, all, btn, icon, input } from './ui.ts'
import {
  fieldsFor,
  profileInfo,
  checkRule,
  checkSpec,
  seriesTools,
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

export interface FormActions {
  changed: (s: Selection) => void
  source: (channel: Scalar) => void
  demo: (straight: boolean) => void
  run: () => void
  save: () => void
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
      <div class="sGroup" id="sPlateau"><span>平台 B</span>${pair(col(2), col(3))}</div>
      <div class="sGroup"><span>扫描行</span>${pair(number('sFirst', '起始扫描行', spec.start, lines - 1), number('sLast', '结束扫描行', spec.end - 1, lines - 1))}</div>
      <div class="sRange"><span id="sCount"></span><button type="button" id="sWhole">全部行</button></div>
    </div>
    <div class="sBlock">
      <div class="sGroup"><span>指标</span><select aria-label="判定指标" id="sMetric"></select></div>
      <div class="sGroup"><span>限值</span>${pair(number('sLow', '下限', rule.low, Number.MAX_VALUE, false), number('sHigh', '上限', rule.high, Number.MAX_VALUE, false))}</div>
      <div class="sChecks">
        <label title="同一方向越过限值至少连续多少行">连续行数${number('sConsecutive', '最少连续超限行数', rule.consecutive, 2000000)}</label>
        <label title="台阶取两段中较低的有效率">有效率 ≥ %${number('sMinValid', '最低有效率 (%)', rule.minValid, 100, false)}</label>
      </div>
    </div>
    <p id="sError" class="danger" role="alert" hidden></p>
    <div class="sButtons"><button id="sSave" type="button">保存方案</button><button type="submit" id="sStart" class="solid">开始测量</button></div>
    ${actions.back ? '<button id="sBack" type="button">返回结果</button>' : ''}
    </form>`
  const form = $<HTMLFormElement>('seriesForm')
  const channel = () => (compare ? (select('sChannel').value as Scalar) : spec.channel)
  const tool = () => select('sTool').value as SeriesTool
  const first = input('sFirst'),
    last = input('sLast')
  const fields = () => fieldsFor(ds, channel(), tool(), scale)
  function tools(key: SeriesTool) {
    const numeric = profileInfo(ds, channel()).numeric
    const keys = (Object.keys(seriesTools) as SeriesTool[]).filter(
      k => numeric || (k !== 'profileLine' && k !== 'arc'),
    )
    select('sTool').innerHTML = keys.map(k => option(k, seriesTools[k])).join('')
    select('sTool').value = keys.includes(key) ? key : 'band'
  }
  function metrics(key?: string) {
    const choices = fields()
    select('sMetric').innerHTML = choices.map(m => option(m.id, metricText(m))).join('')
    select('sMetric').value = key ?? (tool() === 'difference' ? 'delta' : choices[0].id)
    const step = tool() === 'step'
    $('sPlateau').hidden = !step
    $('sColTitle').textContent = step ? '平台 A' : '列'
    input('sp2').disabled = input('sp3').disabled = !step
    if (!key) clearLimits()
  }
  const clearLimits = () => {
    input('sLow').value = input('sHigh').value = ''
  }
  const pins = () =>
    Array.from({ length: tool() === 'step' ? 4 : 2 }, (_, k) => input('sp' + k).valueAsNumber)
  const limit = (id: string) => (input(id).value === '' ? null : input(id).valueAsNumber)
  function read(): Selection {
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
    const rule: Rule = {
      metric: select('sMetric').value,
      low: limit('sLow'),
      high: limit('sHigh'),
      consecutive: input('sConsecutive').valueAsNumber,
      minValid: input('sMinValid').valueAsNumber,
    }
    checkSpec(ds, spec)
    checkRule(rule, fields())
    return { spec, rule }
  }
  const error = (s: string) => {
    $('sError').hidden = !s
    $('sError').textContent = s
  }
  function update() {
    const n = last.valueAsNumber - first.valueAsNumber + 1
    const whole = n === lines && first.valueAsNumber === 0
    $('sWhole').hidden = whole
    $('sCount').textContent =
      n > 0 && n <= lines ? (whole ? '全部 · ' : '') + n.toLocaleString('en-US') + ' 行' : ''
    error('')
    try {
      actions.changed(read())
    } catch {
      /* incomplete edits are checked again on submission */
    }
  }
  if (compare) {
    const c = select('sChannel')
    c.value = spec.channel
    c.onchange = () => {
      tools(tool())
      metrics()
      target = 0
      actions.source(channel())
      update()
    }
  }
  tools(spec.tool)
  metrics(rule.metric)
  select('sMetric').onchange = () => {
    clearLimits()
    update()
  }
  select('sTool').onchange = () => {
    if (tool() === 'step' && input('sp2').value === input('sp3').value) {
      const [a, b] = pins()
      const l = Math.min(a, b),
        h = Math.max(a, b),
        n = Math.max(1, Math.floor((h - l) / 4))
      const next = h - l >= 3 ? [l, l + n, h - n, h] : [0, 1, ds.cols - 2, ds.cols - 1]
      next.forEach((v, k) => (input('sp' + k).value = String(v)))
    }
    metrics()
    target = 0
    update()
  }
  let target = 0
  for (let i = 0; i < 4; i++)
    input('sp' + i).onfocus = () => {
      target = i
    }
  form.oninput = e => {
    if (e.target instanceof HTMLInputElement) update()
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
    pick: (i: number) => {
      input('sp' + target).value = String(i)
      target = (target + 1) % (tool() === 'step' ? 4 : 2)
      update()
    },
  }
}
export const adjustButton = () =>
  `<button id="sEdit" title="调整范围与判定条件">${icon('tune')}调整</button>`

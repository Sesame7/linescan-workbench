import { displayFormat } from './locale.ts'
import { $, all, btn, download, esc, fmt, icon, input } from './ui.ts'
import { check, message, type Dataset } from './model.ts'
import {
  axisList,
  axisNames,
  errorsFor,
  fitStandards,
  standardLimit,
  validateStandard,
  outsideLimit,
  type Axis,
} from './standards.ts'
import { calibrationFile, possibleAxes, readCalibration, type StandardBook } from './standard-file.ts'
import type { Scale } from './scale.ts'
import { closeDrawer } from './shell.ts'

const spanText = (s: Scale) =>
  axisList(s)
    .map(k => fmt(s[k], 5) + ' ' + { column: '列', pitch: '行', x: 'X', z: 'Z', xyz: 'XYZ' }[k])
    .join(' · ')
const rawUnit = (k: Axis) =>
  ({ column: '列数', pitch: '行数', x: 'X 差', z: 'Z 差', xyz: '原始间距' })[k]
export function openStandards(
  ds: Dataset,
  source: StandardBook,
  values: Scale,
  span: Scale,
  apply: (scale: Scale) => void,
  initial = source,
) {
  const dialog = $<HTMLDialogElement>('standardDialog')
  let draft = structuredClone(initial)
  let base = { ...values }
  const allAxes = possibleAxes(ds)
  const choices = axisList(span).filter(k => allAxes.includes(k))
  const mixed = choices.length > 1 && choices.length === axisList(span).length
  const axes = [...new Set([...choices, ...allAxes])]
  dialog.innerHTML = `<div class="batchHead"><strong>标准件与复核</strong>
 <div class="batchActions">
  <input id="stdFile" type="file" accept=".json" hidden>
  <button id="stdLoad">载入标定</button>
  <button id="stdSave">保存标定</button>
  <button class="icon" id="stdClose" aria-label="关闭">${icon('close')}</button>
 </div></div>
 <div class="batchScroll stdBody">
  <div id="stdTitle"><input id="stdName" type="text" maxlength="64" aria-label="标定名称" placeholder="标定名称（可选）">
   <span>${ds.kind === 'points' ? esc(displayFormat(ds.format)) : ds.cols + ' 列 · ' + esc(displayFormat(ds.format))}</span></div>
  <form id="stdEntry" novalidate>
   <label>方向<select id="stdAxis">${mixed ? '<option value="distance">当前两点距离</option>' : ''}${axes.map(k => `<option value="${k}">${axisNames[k]}</option>`).join('')}</select></label>
   <label><span id="stdUnit">原始跨度</span><input type="number" id="stdSpan" step="any" min="0" placeholder="原始值"><span id="stdMixed" hidden>${esc(spanText(span))}</span></label>
   <label>标准长度 · mm<input type="number" id="stdMM" step="any" min="0" placeholder="实际长度"></label>
   <div class="batchActions"><button type="button" id="stdCheck">加入复核</button><button type="submit" class="solid" id="stdAdd">加入标定</button></div>
  </form>
  <div id="stdList"></div>
  <div id="stdFitted"></div>
  <div id="stdChecks"></div>
  <div id="stdNotice" class="dWarning" role="alert" hidden></div>
 </div>
 <div class="batchHead stdFoot">
  <span id="stdStatus"></span>
  <div class="batchActions">
  <button id="stdKeep">保留记录</button>
  <button id="stdApply" class="solid">应用标定</button>
  </div>
 </div>`
  dialog.showModal()
  const axis = $<HTMLSelectElement>('stdAxis')
  const raw = input('stdSpan')
  const mm = input('stdMM')
  const notice = (value = '') => {
    $('stdNotice').textContent = value
    $('stdNotice').hidden = !value
  }
  const changeAxis = () => {
    const multiple = axis.value === 'distance'
    raw.hidden = multiple
    $('stdMixed').hidden = !multiple
    $('stdUnit').textContent = multiple ? '原始跨度' : rawUnit(axis.value as Axis)
    raw.value = multiple ? '' : String(span[axis.value as Axis] ?? '')
  }
  axis.onchange = changeAxis
  changeAxis()
  const readName = () => (draft.name = input('stdName').value.trim())
  function solve() {
    const fitted = draft.rows.some(r => !r.check) ? fitStandards(draft.rows) : {}
    const scale = { ...base, ...fitted }
    return { scale, fitted, stats: errorsFor(draft.rows, scale) }
  }
  function render() {
    notice()
    input('stdName').value = draft.name
    let result: ReturnType<typeof solve> | undefined
    try {
      result = solve()
    } catch (e) {
      notice(message(e))
    }
    const { items, independent, fit } = result?.stats ?? errorsFor(draft.rows, {})
    const spanTable = items
      .map((item, i) => {
        const over = outsideLimit(item, draft.tolerance)
        return `<div class="stdRow"><button data-std-role="${i}" class="${item.check ? 'checking' : ''}" title="切换用途">${item.check ? '复核' : '标定'}</button>
   <span>${spanText(item.span)}</span><span title="标准长度">${fmt(item.mm, 6)}</span>
   <span title="计算值">${fmt(item.measured, 6)}</span><b class="${over ? 'warn' : ''}" title="计算值 − 标准长度">${fmt(item.error, 6)}</b>
   <button class="icon" aria-label="移除第 ${i + 1} 条" data-std-remove="${i}">${icon('close')}</button></div>`
      })
      .join('')
    $('stdList').innerHTML = spanTable
      ? `<div class="stdRow stdHeader"><span>用途</span><span>原始跨度</span><span>标准</span><span>计算</span><span>误差 · mm</span></div>${spanTable}`
      : ''
    for (const b of all('[data-std-remove]'))
      b.onclick = () => {
        draft.rows.splice(Number(b.dataset.stdRemove), 1)
        render()
      }
    for (const b of all('[data-std-role]'))
      b.onclick = () => {
        const r = draft.rows[Number(b.dataset.stdRole)]
        r.check = !r.check
        render()
      }
    const proposal = result?.scale ?? {}
    const fitted = result?.fitted ?? {}
    const scales = axisList(proposal)
      .map(
        k =>
          `<div><span>${axisNames[k]}${fitted[k] ? ' · 拟合' : ''}</span><b>${fmt(proposal[k], 8)}</b></div>`,
      )
      .join('')
    $('stdFitted').innerHTML = scales
      ? `<div class="stdScales">${scales}</div><small>mm / 原始单位</small>`
      : ''
    const summary = []
    if (fit.count) summary.push('标定 RMS ' + fmt(fit.rms, 6) + ' mm')
    if (independent.count) summary.push('复核最大误差 ' + fmt(independent.max, 6) + ' mm')
    if (independent.count < independent.total) summary.push('缺少复核方向的比例')
    $('stdChecks').innerHTML =
      `<span>${summary.join(' · ')}</span>${independent.total ? `<label>复核限差 ±<input id="stdTol" type="number" step="any" min="0" placeholder="不限" value="${draft.tolerance ?? ''}"> mm</label>` : ''}`
    const missing = independent.total - independent.count
    const update = () => {
      const outside = items.filter(r => outsideLimit(r, draft.tolerance)).length
      const status = $('stdStatus')
      status.className = outside || missing ? 'warn' : ''
      status.textContent = outside
        ? outside + ' 项复核超限'
        : missing
          ? missing + ' 项尚未复核'
          : independent.total
            ? independent.total + ' 项复核' + (draft.tolerance === null ? '' : '通过')
            : fit.count
              ? '无独立复核'
              : ''
      btn('stdApply').disabled = !result || !axisList(proposal).length
      btn('stdSave').disabled = !axisList(base).length && !items.length
      btn('stdKeep').disabled = false
    }
    update()
    if (independent.total) {
      const tol = input('stdTol')
      const help = $('stdNotice').textContent || ''
      tol.oninput = () => {
        if (
          tol.validity.badInput ||
          (tol.value !== '' && (tol.valueAsNumber < 0 || tol.valueAsNumber > 1e9))
        ) {
          notice('复核限差应为非负数')
          btn('stdApply').disabled = btn('stdSave').disabled = btn('stdKeep').disabled = true
          return
        }
        draft.tolerance = tol.value === '' ? null : tol.valueAsNumber
        notice(help)
        update()
        all('.stdRow b', $('stdList')).forEach((cell, i) =>
          cell.classList.toggle('warn', outsideLimit(items[i], draft.tolerance)),
        )
      }
    }
  }
  const add = (review: boolean) => {
    try {
      check(draft.rows.length < standardLimit, '最多保留 ' + standardLimit + ' 条标准记录')
      const s = axis.value === 'distance' ? span : { [axis.value]: raw.valueAsNumber }
      check(
        axis.value === 'distance' || (raw.valueAsNumber > 0 && raw.valueAsNumber <= 1e9),
        '请填写正的原始跨度',
      )
      draft.rows.push(validateStandard({ span: s, mm: mm.valueAsNumber, check: review }, allAxes))
      mm.value = ''
      readName()
      render()
      $('stdList').scrollTop = $('stdList').scrollHeight
      mm.focus()
    } catch (e) {
      notice(message(e))
    }
  }
  $('stdEntry').onsubmit = e => {
    e.preventDefault()
    add(false)
  }
  $('stdCheck').onclick = () => add(true)
  input('stdName').oninput = readName
  $('stdLoad').onclick = () => input('stdFile').click()
  input('stdFile').onchange = async () => {
    const file = input('stdFile').files?.[0]
    input('stdFile').value = ''
    if (!file) return
    try {
      check(file.size <= 65536, '标定文件不得超过 64 KiB')
      const data = readCalibration(ds, await file.text())
      if (!dialog.open) return
      base = data.scale
      draft = data.book
      render()
    } catch (e) {
      if (dialog.open) notice(message(e))
    }
  }
  $('stdSave').onclick = () => {
    try {
      readName()
      let s = base
      try {
        s = solve().scale
      } catch {}
      const data = calibrationFile(ds, draft, s)
      download(
        new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }),
        (data.book.name || 'calibration') + '.lsw-cal.json',
      )
    } catch (e) {
      notice(message(e))
    }
  }
  $('stdClose').onclick = () => dialog.close()
  function keep(use: boolean) {
    try {
      readName()
      const s = use ? solve().scale : undefined
      Object.assign(source, draft)
      dialog.close()
      closeDrawer()
      if (s) apply(s)
    } catch (e) {
      notice(message(e))
    }
  }
  $('stdKeep').onclick = () => keep(false)
  $('stdApply').onclick = () => keep(true)
  dialog.onclose = () => dialog.replaceChildren()
  render()
}

import { $, btn, download, esc, fmt, icon, input, modalTask } from './ui.ts'
import { numeric, select } from './box-fields.ts'
import { check, groupLabel, message } from './model.ts'
import type { Workspace } from './workspace.ts'
import type { LaserSpec } from './laser.ts'
import type { LaserCalibration } from './laser-axis.ts'
import type { StandardResult } from './laser-standard.ts'

export function planeSources(ws: Workspace) {
  return ws.index.groups.filter(g => g.kind !== 'points' && g.kind !== 'profile')
}
export function planesDialog(ws: Workspace, spec: LaserSpec, apply: (c: LaserCalibration) => void) {
  const dialog = $<HTMLDialogElement>('planesDialog')
  if (dialog.open) return
  const { ds } = ws
  const { signal, close } = modalTask(dialog, ws.signal)
  const groups = planeSources(ws)
  const choices = groups
    .map(
      g =>
        `<option value="${g.id}">${esc(g.displayName ?? groupLabel(g))}${g.id === ds.id ? ' · 当前' : ''}</option>`,
    )
    .join('')
  const row = (id: string, label: string, z?: number) => `<div class="planeRow">
    <label for="plane${id}">${label}</label>
    <select id="plane${id}" aria-label="${label}数据"><option value="">${id === 'Check' ? '不核验' : '选择数据'}</option>${choices}</select>
    ${numeric('plane' + id + 'Frame', label + '帧号', null, 'placeholder="全部" min="0"')}
    ${numeric('plane' + id + 'Z', label + '高度', z, 'placeholder="mm"')}
    </div>`
  dialog.innerHTML = `<div class="batchHead"><strong>两平面标定</strong><button class="icon" id="planesClose" aria-label="关闭标定">${icon('close')}</button></div>
  <div class="batchScroll batchEditor">
  <form id="planesForm" novalidate>
    <fieldset>
      <div class="planeRow"><span></span><span>标准件</span><span>帧号</span><span>高度 · mm</span></div>
      ${row('Low', '低位', 0)}${row('High', '高位')}${row('Check', '核验')}
      <label class="planeSat">饱和值${numeric('planeWhite', '饱和值', ds.imageWhite, 'min="1"')}</label>
    </fieldset>
    <div id="planeResult" aria-live="polite" hidden></div>
    <div id="planeError" class="dWarning" role="alert" hidden></div>
    <div class="batchActions">
      <button type="button" id="planeCSV" hidden>系数 CSV</button>
      <button class="solid" type="submit" id="planeSolve">求解</button>
      <button class="solid" type="button" id="planeUse" hidden>采用标定</button>
    </div>
  </form></div>`
  $('planesClose').onclick = close
  const result = $('planeResult'),
    form = $<HTMLFormElement>('planesForm'),
    fields = form.querySelector('fieldset')!
  const error = $('planeError')
  let solved: StandardResult | undefined
  const reset = () => {
    solved = undefined
    result.hidden = error.hidden = $('planeUse').hidden = $('planeCSV').hidden = true
    $('planeSolve').hidden = false
    const enabled = !!select('planeCheck').value
    input('planeCheckFrame').disabled = input('planeCheckZ').disabled = !enabled
  }
  const guess = (test: RegExp) => groups.find(g => g.id !== ds.id && test.test(groupLabel(g)))?.id
  select('planeLow').value = String(
    guess(/(?:^|[ \-_.])(low|低位)(?:[ \-_.]|$)/i) ?? (groups.length === 1 ? ds.id : ''),
  )
  select('planeHigh').value = String(
    guess(/(?:^|[ \-_.])(high|高位)(?:[ \-_.]|$)/i) ?? (groups.length === 1 ? ds.id : ''),
  )
  reset()
  form.oninput = reset
  const read = (id: string) => {
    const group = select('plane' + id).value,
      f = input('plane' + id + 'Frame')
    check(group && !f.validity.badInput, '请选择不同的标准件或帧号')
    return {
      id: Number(group),
      frame: f.value ? f.valueAsNumber : null,
      z: input('plane' + id + 'Z').valueAsNumber,
    }
  }
  $('planeUse').onclick = () => {
    if (!solved) return
    close()
    apply(solved.calibration)
  }
  $('planeCSV').onclick = () => {
    if (solved) download(solved.csv, ws.baseName + '-planes.csv')
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (solved || fields.disabled) return
    error.hidden = true
    try {
      const job = {
        settings: ws.settings,
        spec,
        low: read('Low'),
        high: read('High'),
        verify: select('planeCheck').value ? read('Check') : undefined,
        saturation: input('planeWhite').valueAsNumber,
      }
      fields.disabled = btn('planeSolve').disabled = true
      result.innerHTML =
        '<progress id="planeProgress" max="100" value="0" aria-label="标定进度"></progress>'
      result.hidden = false
      const progress = $<HTMLProgressElement>('planeProgress')
      const r = await ws.client.call('fitLaser', job, signal, v => (progress.value = v))
      if (signal.aborted) return
      solved = r
      const { axis, valid, verification: v } = r.calibration
      const field = (a: string, b: string) => `<div class="batchLine"><span>${a}</span><b>${b}</b></div>`
      result.innerHTML =
        field(spec.vertical ? '有效行' : '有效列', valid + ' / ' + axis.length) +
        field('比例范围', fmt(r.minGain, 5) + ' – ' + fmt(r.maxGain, 5) + ' mm/px') +
        (v
          ? field('核验 RMS · ' + v.valid + ' 点', fmt(v.rms, 6) + ' mm') +
            field('平均偏差', fmt(v.bias, 6) + ' mm') +
            field('最大绝对误差', fmt(v.max, 6) + ' mm')
          : '')
      $('planeCSV').hidden = $('planeUse').hidden = false
      $('planeSolve').hidden = true
      btn('planeUse').focus()
    } catch (e) {
      if (signal.aborted) return
      result.hidden = true
      error.textContent = message(e)
      error.hidden = false
    } finally {
      if (!signal.aborted) fields.disabled = btn('planeSolve').disabled = false
    }
  }
  dialog.showModal()
}

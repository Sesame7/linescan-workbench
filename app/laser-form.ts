import { clamp, check, message, type Bounds, type Dataset } from './model.ts'
import { planeSources, planesDialog } from './laser-standard-ui.ts'
import { bindBox, boxFields, field, numeric, select, options } from './box-fields.ts'
import { $, input } from './ui.ts'
import { checkedLaser, frameBox, type LaserSpec } from './laser.ts'
import type { Workspace } from './workspace.ts'

/** A selection may span several stitched frames, but the camera ROI is
 * expressed inside a single frame and repeated in exactly that place. */
export function localBox(ds: Dataset, b: Bounds) {
  const frame = clamp(Math.floor((b.top + b.bottom - 1) / (2 * ds.rows)) + ds.first, ds.first, ds.last)
  const offset = (frame - ds.first) * ds.rows
  return {
    frame,
    roi: {
      left: b.left,
      right: b.right,
      top: Math.max(0, b.top - offset),
      bottom: Math.min(ds.rows, b.bottom - offset),
    },
  }
}
export function laserForm(
  ws: Workspace,
  s: LaserSpec,
  at: number,
  onBox: (b: Bounds) => void,
  run: () => void,
) {
  const { ds } = ws
  const single = { ...ds, first: 0, last: 0 }
  const camera = (id: string, title: string, value: number | null, placeholder: string) =>
    `<label>${title}${numeric(id, title, value, 'placeholder="' + placeholder + '"')}</label>`
  const scope = ds.first !== ds.last
  let calibration = s.calibration
  const possible = ds.linearGray && !ds.cut && (scope || planeSources(ws).length >= 2)
  $('surfaceBody').innerHTML = `<form id="surfaceForm" novalidate>
 <div class="sBlock">
 ${scope ? field('范围', `<select id="laserFrames">${options({ all: '全部帧', one: '单帧' })}</select>`) : ''}
 <div id="laserOne" hidden>${field('相机帧', numeric('laserFrame', '相机帧', s.frame ?? at))}</div>
 ${boxFields(single, s.roi).replaceAll('扫描行', '帧内行')}
 </div>
 <div class="sBlock">
 ${field('取点方式', `<select id="laserAxis">${options({ x: '逐列 · 求行坐标', y: '逐行 · 求列坐标' })}</select>`)}
 <div class="sChecks">${camera('laserLevel', '灰度阈值', s.level, '自动')}${camera('laserValid', '有效率 ≥ %', s.minValid, '')}</div>
 ${field('宽度 · px', `<div class="sPair">${numeric('laserMin', '最小宽度', s.minWidth)}<span>–</span>${numeric('laserMax', '最大宽度', s.maxWidth)}</div>`)}
 </div>
 <details class="sBlock" id="laserScale"><summary id="laserMethod">高度标定</summary>
 <div class="sChecks" id="laserManual">
 ${camera('laserZero', '零位 · px', s.zero, '0')}
 ${camera('laserDepth', '位移 · mm/px', s.depth, '可为负')}
 </div>
 <button type="button" id="laserPlanes" class="rowButton">两平面标定…</button>
 <div class="sInset" id="laserTable">
 <div class="sActions"><span id="laserSpan"></span><button type="button" id="laserClear">清除</button></div>
 <label><input id="laserExtend" type="checkbox" ${s.extend ? 'checked' : ''}> 允许范围外推</label>
 </div>
 <div class="sChecks">
 ${camera('laserAcross', '横向 · mm/px', s.transverse, '未标定')}
 ${camera('laserTravel', '步长 · mm/帧', s.travel, '未标定')}
 </div></details>
 <p id="dError" role="alert" class="dWarning" hidden></p>
 <div class="sButtons"><button id="dSave" type="button">保存方案</button><button id="laserRun" type="submit" class="solid">提取光条</button></div>
 </form>`
  select('laserAxis').value = s.vertical ? 'y' : 'x'
  if (scope) select('laserFrames').value = s.frame === null ? 'all' : 'one'
  const one = () => scope && select('laserFrames').value === 'one'
  const value = (id: string) => input(id).valueAsNumber
  let frame = s.frame ?? at
  const box = bindBox(
    single,
    () => {
      const local = localBox(ds, ws.grid!.view.area)
      frame = local.frame
      input('laserFrame').value = String(frame)
      return local.roi
    },
    b => onBox(frameBox(ds, frame, b)),
  )
  const change = () => {
    $('laserOne').hidden = !one()
    const n = value('laserFrame')
    if (Number.isSafeInteger(n) && n >= ds.first && n <= ds.last) {
      frame = n
      box.set(box.read())
    }
  }
  if (scope) select('laserFrames').onchange = change
  input('laserFrame').onchange = () => {
    change()
    if (value('laserFrame') === frame) {
      ws.grid!.view.frameArea(
        frameBox(ds, frame, { left: 0, right: ds.cols, top: 0, bottom: ds.rows }),
        0.92,
      )
      ws.grid!.refresh()
    }
  }
  $('laserOne').hidden = !one()
  $('surfaceForm').onsubmit = e => {
    e.preventDefault()
    run()
  }
  $('dSave').onclick = () => $('savePlan').click()
  $('surfaceForm').oninput = () => {
    $('dError').hidden = true
  }
  const optional = (id: string) => {
    const el = input(id)
    check(!el.validity.badInput, '请输入完整数值')
    return el.value === '' ? null : el.valueAsNumber
  }
  const show = () => {
    $('laserManual').hidden = !!calibration
    $('laserPlanes').hidden = !possible || !!calibration
    $('laserTable').hidden = !calibration
    $('laserMethod').textContent =
      '高度标定' + (calibration ? ' · 两平面' : input('laserDepth').value ? ' · 固定比例' : '')
    if (calibration) {
      const { axis, valid } = calibration
      $('laserSpan').textContent = axis.low + ' – ' + axis.high + ' mm · ' + valid + '/' + axis.length
    }
  }
  $('laserClear').onclick = () => {
    calibration = undefined
    input('laserExtend').checked = false
    $('dError').hidden = true
    show()
  }
  input('laserDepth').onchange = show
  show()
  const form = {
    box(b: Bounds) {
      const local = localBox(ds, b)
      frame = local.frame
      input('laserFrame').value = String(frame)
      box.set(local.roi)
    },
    read() {
      return checkedLaser(ds, {
        frame: one() ? value('laserFrame') : null,
        roi: box.read(),
        vertical: select('laserAxis').value === 'y',
        level: optional('laserLevel'),
        minValid: value('laserValid'),
        minWidth: value('laserMin'),
        maxWidth: value('laserMax'),
        zero: calibration ? 0 : value('laserZero'),
        depth: calibration ? null : optional('laserDepth'),
        ...(calibration && {
          calibration,
          ...(input('laserExtend').checked && { extend: true as const }),
        }),
        transverse: optional('laserAcross'),
        travel: optional('laserTravel'),
      })
    },
  }
  $('laserPlanes').onclick = () => {
    try {
      planesDialog(ws, form.read(), c => {
        calibration = c
        input('laserDepth').value = ''
        input('laserZero').value = '0'
        $('dError').hidden = true
        show()
        $('laserTable').scrollIntoView({ block: 'nearest' })
      })
    } catch (e) {
      $('dError').textContent = message(e)
      $('dError').hidden = false
    }
  }
  return form
}

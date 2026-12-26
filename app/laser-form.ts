import { clamp, check, type Bounds, type Dataset } from './model.ts'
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
 <details class="sBlock" id="laserScale"><summary>线性标定${s.depth ? ' · 已设位移比例' : ''}</summary>
 <div class="sChecks">
 ${camera('laserZero', '零位 · px', s.zero, '0')}
 ${camera('laserDepth', '位移 · mm/px', s.depth, '可为负')}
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
  return {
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
        zero: value('laserZero'),
        depth: optional('laserDepth'),
        transverse: optional('laserAcross'),
        travel: optional('laserTravel'),
      })
    },
  }
}

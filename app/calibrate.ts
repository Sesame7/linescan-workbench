import { intrinsicScale, type Scale } from './scale.ts'
import { $, btn, input, toast } from './ui.ts'
import { closeDrawer, showDrawer } from './shell.ts'
import type { Workspace } from './workspace.ts'
import { openStandards } from './standard-ui.ts'

const names: Record<keyof Scale, string> = {
  column: '列距 · mm/列',
  pitch: '行距 · mm/行',
  x: 'X · mm/单位',
  z: 'Z · mm/单位',
  xyz: 'XYZ · mm/单位',
}
export function encoderPitch(travel: number, pulses: number, perLine: number) {
  return (travel * perLine) / pulses
}
export function calibrate(
  ws: Workspace,
  keys: (keyof Scale)[],
  apply: (scale: Scale) => void,
  owner = btn('rulerScale'),
  span: Scale = {},
  distance?: number,
) {
  const { paired } = ws.ds,
    scale = ws.ruler.scaleValues
  const fixed = intrinsicScale(ws.ds)
  if (ws.ds.coordinates && keys.includes('x')) keys = keys.filter(k => k !== 'pitch')
  keys = keys.filter(k => !fixed[k])
  if (!keys.length)
    return toast(
      fixed.xyz
        ? '实测点云坐标已是毫米'
        : fixed.z
          ? '两平面高度已按毫米标定'
          : '等距图的行距已由编码器确定',
    )
  const form = (id: string, title: string, initial?: number) =>
    `<label class="form-row">${title}<input type="number" min="0" step="any" id="${id}" value="${initial ?? ''}"></label>`
  const fields = keys
    .map(key =>
      form(
        'scale-' + key,
        key === 'x' && ws.ds.coordinates
          ? 'X、Y · mm/单位'
          : key === 'z' && paired
            ? 'R · mm/单位'
            : names[key],
        scale[key],
      ),
    )
    .join('')
  const encoder = keys.includes('pitch')
    ? `<details><summary>用编码器计算行距</summary>
    ${form('encTravel', '每转行程 · mm')}${form('encCount', '每转脉冲数')}${form('encLine', '每行脉冲数', 1)}
    <button class="rowButton" id="computePitch">填入行距</button></details>`
    : ''
  const reference =
    distance && keys.includes('column') && keys.includes('pitch')
      ? `<details><summary>按已知长度等比标定</summary>
    ${form('refLength', '两点实际距离 · mm')}
    <button class="rowButton" id="computeGrid">填入相同行列距</button></details>`
      : ''
  if (
    !showDrawer(
      owner,
      '测量标定',
      `<div id="scaleForm">
    <fieldset>${fields}</fieldset>${encoder}${reference}
    <button class="rowButton" id="standardOpen">标准件与复核</button>
    <div class="pair"><button id="scaleRemove">清除标定</button><button class="solid" id="scaleApply">应用</button></div></div>`,
    )
  )
    return
  const read = (id: string) => {
    const el = input(id),
      v = el.valueAsNumber
    if (!Number.isFinite(v) || v <= 0 || v > 1e9) {
      el.focus()
      toast('请输入大于 0 且不超过 10⁹ 的数值')
      return
    }
    return v
  }
  if (encoder)
    $('computePitch').onclick = () => {
      const travel = read('encTravel')
      if (!travel) return
      const count = read('encCount')
      if (!count) return
      const line = read('encLine')
      if (!line) return
      input('scale-pitch').value = String(encoderPitch(travel, count, line))
    }
  if (reference)
    $('computeGrid').onclick = () => {
      const len = read('refLength')
      if (!len) return
      input('scale-column').value = input('scale-pitch').value = String(len / distance!)
    }
  const proposed = () => {
    const next = { ...scale }
    for (const key of keys) {
      const field = input('scale-' + key)
      if (!field.value && !field.validity.badInput) {
        delete next[key]
        continue
      }
      const value = read('scale-' + key)
      if (!value) return
      next[key] = value
    }
    return next
  }
  $('standardOpen').onclick = () => {
    const next = proposed()
    if (next) openStandards(ws.ds, ws.ruler.standards, next, span, apply)
  }
  $('scaleApply').onclick = () => {
    const next = proposed()
    if (!next) return
    if (!Object.keys(next).length) return toast('请至少填写一个方向的比例')
    closeDrawer()
    apply(next)
  }
  btn('scaleRemove').disabled = !Object.keys(scale).some(k => !Object.hasOwn(fixed, k))
  $('scaleRemove').onclick = () => {
    closeDrawer()
    apply(fixed)
  }
  $('scaleForm').onkeydown = e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      const id = e.target.id
      $(
        id.startsWith('enc') ? 'computePitch' : id === 'refLength' ? 'computeGrid' : 'scaleApply',
      ).click()
      e.preventDefault()
    }
  }
}

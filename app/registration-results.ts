import { $, all, fmt, comma, pressed, icon } from './ui.ts'
import type { Workspace } from './workspace.ts'
import { pairLayout, pairPane } from './registration-view.ts'
import { colorLimit, tintGap } from './registration-output.ts'
import { registrationStatus, type Registration } from './registration.ts'
import { poses, type Side } from './point-pair.ts'
import { matrix, type Vec } from './rigid.ts'
import { statusText } from './suite.ts'

export const pointAt = (p: Float64Array, k: number): Vec => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]]
export const directions: Side[] = ['current', 'reference']
const overlapColors = [
  [61, 204, 189],
  [255, 158, 70],
]
const cap = (s: string, n: number, total: number) =>
  s + ' · ' + comma(n) + (n < total ? ' / ' + comma(total) : '') + ' 点'

export function registrationResults(ws: Workspace, r: Registration, signal: AbortSignal) {
  const { current, reference, solution: s, spec: q } = r
  const { status, error } = registrationStatus(r)
  const a = current.view!,
    b = reference.view!
  const limit = colorLimit(r)
  const full = new Float64Array(a.xyz.length + b.xyz.length)
  full.set(a.xyz)
  full.set(b.xyz, a.xyz.length)
  const layout = pairLayout(ws, full)
  const host = $('regViews')
  host.classList.remove('pairSplit')
  host.innerHTML =
    '<div id="regOutput" class="pairPane"></div><div id="regKey"></div><div id="regProbe" hidden></div>'
  const pane = pairPane($('regOutput'), signal, '配准结果', i => probe(i, false))
  type Mode = Side | 'overlay'
  let layer: Mode = 'current'
  const tag = $('regStatus')
  tag.innerHTML = `<strong class="batchStatus ${status}">${statusText[status]}</strong>${error ? '<span class="regWarning">' + error + '</span>' : ''}`
  $('regFooter').innerHTML = `<div id="regStats"></div>
   <button id="regDetails">详情 ${icon('down')}</button>
   <div id="regSummary" hidden></div>`
  const panel = $('regSummary')
  const noise =
    32 *
    Number.EPSILON *
    r.scale *
    Math.max(...s.transform.from.map(Math.abs), ...s.transform.to.map(Math.abs))
  const value = (n: number, d = 5) => (n > 0 && n < noise ? '≈0' : fmt(n, d))
  const units = (n: number) => value(n) + ' ' + r.unit
  $('regDetails').onclick = () => {
    panel.hidden = !panel.hidden
    if (panel.hidden) return
    const describe = (p: typeof current) =>
      [
        comma(p.count) + ' 实测',
        p.omitted ? comma(p.omitted) + ' 跳过' : '',
        p.within !== undefined ? '范围内 ' + comma(p.within) + ' / ' + comma(p.count) : '',
        '均值 ' + units(p.mean),
        '中位 ' + units(p.median),
      ]
        .filter(Boolean)
        .join(' · ')
    const fit = s.used
      ? ` · 保留 ${comma(s.used)} / ${comma(s.total!)} · ${s.iterations} 次迭代 · 拟合 RMS ${units(s.before! * r.scale)} → ${units(s.after! * r.scale)}`
      : ''
    const detail = r.controls.length
      ? `<div>对应点残差 · ${r.controls.map((p, i) => `<button data-control="${i}" title="定位对应点">#${i + 1} ${units(p.distance)}</button>`).join('')}</div>`
      : ''
    const rows = matrix(s.transform)
    const values = Array.from({ length: 4 }, (_, i) =>
      rows
        .slice(4 * i, 4 * i + 4)
        .map(v => Number(v.toPrecision(10)))
        .join('  '),
    ).join('\n')
    panel.innerHTML = `<div><div>${poses[q.method]}${fit}${q.tolerance === null ? '' : ' · 距离 ≤ ' + units(q.tolerance) + ' · 双向覆盖率 ≥ ' + q.minCoverage + '%'}</div>${detail}
    <div>当前 · ${describe(current)}</div><div>参考 · ${describe(reference)}</div></div>
    <details><summary>当前 → 参考 · 原坐标变换</summary><pre>${values}</pre></details>`
    for (const button of all('[data-control]', panel))
      button.onclick = () => {
        const index = Number(button.dataset.control),
          p = r.controls[index]
        update('overlay')
        const box = $('regProbe')
        box.hidden = false
        box.textContent =
          '对应点 ' +
          (index + 1) +
          ' · 当前 #' +
          p.id +
          ' ↔ 参考 #' +
          p.match +
          ' · ' +
          units(p.distance)
        pane.mark([{ point: p.aligned }, { point: p.neighbor }], true)
      }
  }

  function probe(k: number, locate: boolean) {
    const box = $('regProbe')
    if (k < 0) {
      box.hidden = true
      pane.mark([])
      return
    }
    const forward = layer === 'current' || (layer === 'overlay' && k < a.ids.length)
    const d = forward ? a : b
    if (!forward && layer === 'overlay') k -= a.ids.length
    const x = pointAt(d.xyz, k),
      y = pointAt(d.neighbor, k)
    const title = forward ? '当前' : '参考'
    box.hidden = false
    box.textContent =
      title +
      ' #' +
      d.ids[k] +
      ' ↔ ' +
      (forward ? '参考' : '当前') +
      ' #' +
      d.matches[k] +
      ' · ' +
      units(d.distance[k])
    box.title = x.map(v => fmt(v, 6)).join(', ') + ' → ' + y.map(v => fmt(v, 6)).join(', ')
    pane.mark([{ point: x }, { point: y }], locate)
  }
  function update(mode: Mode, preserve = true) {
    layer = mode
    for (const el of all('[data-direction]')) pressed(el, el.dataset.direction === layer)
    $('regProbe').hidden = true
    const key = $('regKey'),
      stats = $('regStats')
    const amount = (d: typeof current) =>
      d.within === undefined ? '' : fmt((100 * d.within) / d.count, 3) + '%'
    const display = $<HTMLOptionElement>('regPLY')
    display.disabled = mode === 'overlay'
    if (display.disabled && display.selected) $<HTMLSelectElement>('regFormat').value = 'csv'
    if (mode === 'overlay') {
      const rgb = new Uint8Array(full.length)
      for (let j = 0; j < rgb.length; j += 3) rgb.set(overlapColors[Number(j >= a.xyz.length)], j)
      pane.update('叠加', layout, rgb, 0, preserve)
      key.innerHTML = '<i class="swatch current"></i>当前<i class="swatch reference"></i>参考'
      stats.textContent =
        q.tolerance === null
          ? '双向最大距离 ' + units(Math.max(current.max, reference.max))
          : '双向覆盖率 ' + amount(current) + ' / ' + amount(reference)
      return
    }
    const d = r[mode],
      v = d.view!
    const rgb = new Uint8Array(v.xyz.length)
    for (let i = 0; i < v.distance.length; i++) tintGap(v.distance[i], limit, rgb, 3 * i)
    const forward = mode === 'current'
    pane.update(
      cap(forward ? r.source : q.reference, v.ids.length, d.count),
      layout,
      rgb,
      forward ? 0 : a.xyz.length,
      preserve,
    )
    key.innerHTML = `0<i class="gradient"></i>${units(limit)}${q.tolerance !== null ? '<i class="swatch over"></i>超出' : ''}`
    stats.innerHTML = `${q.tolerance === null ? '' : '<span>覆盖率 <b>' + amount(d) + '</b></span>'}
     <span>均方根 <b>${value(d.rms, 4)}</b></span><span>P95 <b>${value(d.p95, 4)}</b></span>
     <button id="regWorst" title="定位最大差异">${icon('locate')}最大 ${units(d.max)}</button>`
    $('regWorst').onclick = () => probe(v.ids.indexOf(d.worst.id), true)
  }
  for (const el of all('[data-direction]')) el.onclick = () => update(el.dataset.direction as Mode)
  update('current', false)
  return () => (layer === 'reference' ? ('reference' as const) : ('current' as const))
}

import { check, groupLabel, type Scalar, type Bounds } from './model.ts'
import { $, input, esc } from './ui.ts'
import { bindBox, boxFields, field, numeric, options, select } from './box-fields.ts'
import { checkedSurface, references, signs, surfaceUnit, type SurfaceSpec } from './surface.ts'
import type { Workspace } from './workspace.ts'
import { isRidge, initialRidge } from './ridge.ts'

export function surfaceForm(
  ws: Workspace,
  spec: SurfaceSpec,
  changed: (box: Bounds) => void,
  run: () => void,
) {
  const { ds, grid, index } = ws,
    { peer: p } = spec
  const groups = index.groups.filter(g => g.id !== ds.id && g.kind !== 'points' && g.kind !== 'profile')
  const refs = groups.length || p ? references : { ...references, peer: '' }
  const channels =
    ws.mode === 'compare'
      ? field(
          '通道',
          `<select id="dChannel"><option value="height">${ds.paired ? 'R / X' : '高度'}</option><option value="image">灰度</option></select>`,
        )
      : ''
  const available = groups.map(g => `<option value="${g.id}">${esc(groupLabel(g))}</option>`).join('')
  const body = $('surfaceBody')
  body.innerHTML = `<form id="surfaceForm" novalidate>
    <div class="sBlock">${channels}${boxFields(ds, spec.box)}</div>
    <div class="sBlock">
     ${field('基准', '<select id="dBase">' + options(Object.fromEntries(Object.entries(refs).filter(([, label]) => label))) + '</select>')}
     <div id="dFixed" hidden>${field('基准值', numeric('dLevel', '基准值', spec.level))}</div>
     <div id="dRidge" class="sChecks" hidden>
       <label>背景距离 · px${numeric('dBackground', '背景距离', spec.ridge?.radius ?? null, 'min="2" max="256"')}</label>
       <label>最短跨度 · px${numeric('dSpan', '最短跨度', spec.ridge?.span ?? null, 'min="1"')}</label>
     </div>
     <div id="dReference" class="sInset" hidden>
       ${field('参考件', `<select id="dPeer">${available}</select>`)}
       <div class="sChecks"><label>偏移列${numeric('dX', '参考件列偏移', p?.dx ?? 0)}</label><label>偏移行${numeric('dY', '参考件行偏移', p?.dy ?? 0)}</label></div>
       <div class="sChecks"><label>搜索半径 · px${numeric('dRadius', '搜索半径，0 为手动', p?.radius ?? 16, 'min="0" max="64" title="0 为手动偏移"')}</label>
       <label class="pair"><input id="dReverse" type="checkbox" ${p?.reverse ? 'checked' : ''}>反向扫描</label></div>
       <small id="dPeerNote"></small>
     </div>
     ${field('方向', '<select id="dSign">' + options(signs) + '</select>')}
     <label class="sGroup"><span>偏差限</span><span class="dUnit">${numeric('dLimit', '偏差限', spec.tolerance, 'min="0" placeholder="自动筛查"')}<span id="dUnit"></span></span></label>
     <div class="sChecks"><label>最小面积 · px${numeric('dMin', '最小面积', spec.minimum, 'min="1"')}</label><label>最低有效率 · %${numeric('dValid', '最低有效率', spec.minValid, 'min="0" max="100"')}</label></div>
    </div>
    <p id="dError" class="dWarning" role="alert" hidden></p>
    <div class="sButtons"><button type="button" id="dSave">保存方案</button><button type="submit" class="solid" id="dRun">开始检测</button></div>
  </form>`
  body.scrollTop = 0
  const box = bindBox(ds, () => grid!.view.area, changed)
  const channel = () => (channels ? (select('dChannel').value as Scalar) : spec.channel)
  const base = select('dBase')
  base.value = spec.baseline
  select('dSign').value = spec.sign
  if (p) select('dPeer').value = String(groups.find(g => groupLabel(g) === p.name)?.id ?? '')
  const tune = () => {
    $('dFixed').hidden = base.value !== 'fixed'
    $('dRidge').hidden = !isRidge(base.value)
    $('dReference').hidden = base.value !== 'peer'
    $('dUnit').textContent = surfaceUnit(channel(), ws.ruler.scaleValues)
    $('dPeerNote').textContent =
      input('dRadius').valueAsNumber === 0 ? '按指定偏移逐像素比较' : '自动对齐 · 偏移从当前件指向参考件'
  }
  base.onchange = () => {
    if (isRidge(base.value)) {
      let area = spec.box
      try {
        area = box.read()
      } catch {}
      const initial = initialRidge(area, base.value === 'ridgeY')
      if (!input('dBackground').value) input('dBackground').value = String(initial.radius)
      if (!input('dSpan').value) input('dSpan').value = String(initial.span)
    }
    tune()
  }
  input('dRadius').oninput = tune
  if (channels) {
    const ch = select('dChannel')
    ch.value = spec.channel
    ch.onchange = () => {
      input('dLevel').value = input('dLimit').value = ''
      tune()
    }
  }
  tune()
  $('dSave').onclick = () => $('savePlan').click()
  $('surfaceForm').onsubmit = e => {
    e.preventDefault()
    run()
  }
  $('surfaceForm').addEventListener('input', () => {
    $('dError').hidden = true
  })
  const read = () => {
    const limit = input('dLimit')
    check(!limit.validity.badInput, '偏差限无效')
    const actual: SurfaceSpec = {
      box: box.read(),
      channel: channel(),
      baseline: base.value as SurfaceSpec['baseline'],
      sign: select('dSign').value as SurfaceSpec['sign'],
      tolerance: limit.value === '' ? null : limit.valueAsNumber,
      minimum: input('dMin').valueAsNumber,
      minValid: input('dValid').valueAsNumber,
    }
    if (actual.baseline === 'fixed') actual.level = input('dLevel').valueAsNumber
    if (isRidge(actual.baseline))
      actual.ridge = { radius: input('dBackground').valueAsNumber, span: input('dSpan').valueAsNumber }
    if (actual.baseline === 'peer') {
      const g = groups.find(g => String(g.id) === select('dPeer').value)
      check(
        g && index.groups.filter(item => groupLabel(item) === groupLabel(g)).length === 1,
        '参考件缺失或名称重复',
      )
      actual.peer = {
        name: groupLabel(g),
        reverse: input('dReverse').checked,
        dx: input('dX').valueAsNumber,
        dy: input('dY').valueAsNumber,
        radius: input('dRadius').valueAsNumber,
      }
    }
    return checkedSurface(ds, actual)
  }
  return { read, box: box.set }
}

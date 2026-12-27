import { check, groupLabel, type Scalar, type Bounds } from './model.ts'
import { $, input, esc } from './ui.ts'
import { bindBox, boxFields, field, numeric, options, select } from './box-fields.ts'
import { checkedSurface, references, signs, surfaceUnit, type SurfaceSpec } from './surface.ts'
import type { Workspace } from './workspace.ts'
import { isRidge, initialRidge } from './ridge.ts'
import { blocks } from './compare.ts'

export function surfaceForm(
  ws: Workspace,
  spec: SurfaceSpec,
  changed: (box: Bounds) => void,
  run: () => void,
) {
  const { ds, grid, index } = ws,
    { peer: p } = spec
  const groups = index.groups.filter(g => g.id !== ds.id && g.kind !== 'points' && g.kind !== 'profile')
  const refs = {
    ...references,
    peer: groups.length || p ? references.peer : '',
    model: spec.model ? references.model : '',
  }
  const channels =
    ws.mode === 'compare'
      ? field(
          '通道',
          `<select id="dChannel"><option value="height">${ds.paired ? 'R / X' : '高度'}</option><option value="image">灰度</option></select>`,
        )
      : ''
  const available = groups
    .map(g => `<option value="${g.id}">${esc(g.displayName ?? groupLabel(g))}</option>`)
    .join('')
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
       ${field('对照组', `<select id="dPeer">${available}</select>`)}
       <label class="pair" id="dPassRow" hidden><input id="dPass" type="checkbox">按过车配准</label>
       <div id="dManual">
       <div class="sChecks"><label>偏移列${numeric('dX', '参考件列偏移', p?.dx ?? 0)}</label><label>偏移行${numeric('dY', '参考件行偏移', p?.dy ?? 0)}</label></div>
       <div class="sChecks"><label>搜索半径 · px${numeric('dRadius', '搜索半径，0 为手动', p?.radius ?? 16, 'min="0" max="64" title="0 为手动偏移"')}</label>
       <label class="pair"><input id="dReverse" type="checkbox" ${p?.reverse ? 'checked' : ''}>反向扫描</label></div>
       </div>
       ${field('比较', '<select id="dBlock"><option value="1">逐像素</option>' + blocks.map(n => `<option value="${n}">${n} × ${n} 中位数</option>`).join('') + '</select>')}
       <label class="pair" id="dCenterRow" hidden><input id="dCenter" type="checkbox">扣除选区中位差</label>
     </div>
     ${field('方向', '<select id="dSign">' + options(signs) + '</select>')}
     <label class="sGroup"><span id="dLimitText">偏差限</span><span class="dUnit">${numeric('dLimit', '偏差限', spec.tolerance, 'min="0" placeholder="自动筛查"')}<span id="dUnit"></span></span></label>
     <div class="sChecks"><label><span id="dMinLabel"></span>${numeric('dMin', '最小面积', spec.minimum, 'min="1"')}</label><label><span id="dValidLabel"></span>${numeric('dValid', '最低有效率', spec.minValid, 'min="0" max="100"')}</label></div>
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
  const group = select('dPeer'),
    pass = input('dPass'),
    block = select('dBlock'),
    center = input('dCenter')
  if (p) group.value = String(groups.find(g => groupLabel(g) === p.name)?.id ?? '')
  else if (ds.otherId !== undefined) group.value = String(ds.otherId)
  const canRegister = () => ds.otherId !== undefined && String(ds.otherId) === group.value
  pass.checked = p ? !!p.pass : canRegister()
  center.checked = !!p?.center
  block.value = String(p ? (p.block ?? 1) : pass.checked && spec.channel === 'height' ? 5 : 1)
  const tune = () => {
    $('dFixed').hidden = base.value !== 'fixed'
    $('dRidge').hidden = !isRidge(base.value)
    $('dReference').hidden = base.value !== 'peer'
    const learned = base.value === 'model'
    if (channels) {
      select('dChannel').disabled = learned
      if (learned) select('dChannel').value = 'image'
    }
    select('dSign').closest('label')!.hidden = learned
    if (learned) select('dSign').value = 'positive'
    $('dUnit').textContent = surfaceUnit(
      channel(),
      ws.ruler.scaleValues,
      base.value as SurfaceSpec['baseline'],
    )
    const caption = learned ? '分数阈值' : '偏差限'
    $('dLimitText').textContent = caption
    input('dLimit').setAttribute('aria-label', caption)
    input('dLimit').max = learned ? '100' : ''
    input('dLimit').placeholder = learned ? '0 – 100' : '自动筛查'
    $('dPassRow').hidden = !canRegister() && !pass.checked
    $('dManual').hidden = pass.checked
    const blocked = base.value === 'peer' && block.value !== '1'
    $('dCenterRow').hidden = !blocked
    $('dMinLabel').textContent = blocked ? '最小连片 · 块' : '最小面积 · px'
    $('dValidLabel').textContent = blocked ? '最低可比率 · %' : '最低有效率 · %'
  }
  let trained = base.value === 'model'
  base.onchange = () => {
    if (trained !== (base.value === 'model')) {
      trained = !trained
      input('dLimit').value = trained ? String(spec.tolerance) : ''
      select('dSign').value = trained ? 'positive' : 'both'
    }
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
  group.onchange = () => {
    pass.checked = canRegister()
    if (pass.checked && channel() === 'height') block.value = '5'
    tune()
  }
  pass.onchange = block.onchange = tune
  if (channels) {
    const ch = select('dChannel')
    ch.value = spec.channel
    ch.onchange = () => {
      input('dLevel').value = input('dLimit').value = ''
      if (pass.checked) block.value = channel() === 'height' ? '5' : '1'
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
    if (actual.baseline === 'model') actual.model = spec.model
    if (actual.baseline === 'fixed') actual.level = input('dLevel').valueAsNumber
    if (isRidge(actual.baseline))
      actual.ridge = { radius: input('dBackground').valueAsNumber, span: input('dSpan').valueAsNumber }
    if (actual.baseline === 'peer') {
      const g = groups.find(g => String(g.id) === select('dPeer').value)
      check(
        g && index.groups.filter(item => groupLabel(item) === groupLabel(g)).length === 1,
        '参考件缺失或名称重复',
      )
      check(!pass.checked || canRegister(), '未找到配准的另一趟过车数据')
      const step = Number(block.value)
      actual.peer = {
        name: groupLabel(g),
        ...(pass.checked
          ? { pass: true as const, reverse: true, dx: 0, dy: 0, radius: 0 }
          : {
              reverse: input('dReverse').checked,
              dx: input('dX').valueAsNumber,
              dy: input('dY').valueAsNumber,
              radius: input('dRadius').valueAsNumber,
            }),
        ...(step > 1 && { block: step, ...(center.checked && { center: true as const }) }),
      }
    }
    return checkedSurface(ds, actual)
  }
  return { read, box: box.set }
}

import { $, btn, input, fmt, esc } from './ui.ts'
import { showDrawer, closeDrawer } from './shell.ts'
import { select, numeric } from './box-fields.ts'
import { checkPattern, type Pattern, type PatternSpec } from './pattern.ts'
import { message, type Dataset } from './model.ts'

export function editPattern(
  ds: Dataset,
  spec: PatternSpec,
  result: Pattern | undefined,
  apply: (s: PatternSpec) => void,
) {
  const q = spec.rule
  const peaks = result?.peaks
  const field = (id: string, label: string, value: number | null, extra = '') =>
    `<label class="form-row"><span ${id === 'pPitch' ? 'id="pUnit"' : ''}>${label}</span>${numeric(id, label, value, extra)}</label>`
  const summary = result
    ? `<dl>${peaks ? `<dt>主峰 / 弱峰</dt><dd>${peaks.main.length} / ${peaks.weak.length}</dd><dt>周期 / 自相关</dt><dd>${peaks.pitch} / ${fmt(peaks.score, 3)}</dd>` : ''}
     <dt>有效率</dt><dd>${fmt(result.fraction, 2)}%</dd>${result.issue ? '<dt>复核</dt><dd>' + esc(result.issue) + '</dd>' : ''}</dl>`
    : ''
  if (
    !showDrawer(
      btn('pRule'),
      '周期判定',
      `<form id="pForm">
    ${summary}
    <label class="form-row">方向<select id="pAxis" ${spec.sampleBand ? 'disabled' : ''}><option value="line">沿扫描行</option><option value="column">沿列</option></select></label>
    <label class="form-row">特征<select id="pPolarity"><option value="high">高峰</option><option value="low">低谷</option></select></label>
    <fieldset><legend>判定条件</legend>
      ${field('pCount', '主峰数量', q.count, 'placeholder="未设限"')}
      ${field('pWeak', '弱峰上限', q.weak, 'placeholder="未设限"')}
      ${field('pPitch', '间距', q.pitch, 'placeholder="自动"')}
      ${field('pTolerance', '间距偏差（%）', q.tolerance)}
      ${field('pValid', '最低有效率（%）', q.minValid)}
      ${peaks && peaks.main.length >= 3 ? '<button id="pUse" class="rowButton" type="button">取当前主峰数与周期</button>' : ''}
    </fieldset>
    <p class="danger" id="pError" hidden></p>
    <div class="sButtons"><button id="pSave" type="button">保存方案</button><button id="pApply" class="solid">应用</button></div></form>`,
    )
  )
    return
  const along = select('pAxis'),
    polarity = select('pPolarity')
  along.value = q.along ? 'line' : 'column'
  polarity.value = q.inverted ? 'low' : 'high'
  const units = () => {
    $('pUnit').textContent = along.value === 'line' ? '间距（行）' : '间距（列）'
  }
  units()
  along.onchange = polarity.onchange = () => {
    units()
    input('pCount').value = input('pPitch').value = input('pWeak').value = ''
    if ($('pUse'))
      $('pUse').hidden =
        (along.value === 'line') !== q.along || (polarity.value === 'low') !== q.inverted
  }
  if (peaks && $('pUse'))
    $('pUse').onclick = () => {
      input('pCount').value = String(peaks.main.length)
      input('pPitch').value = String(peaks.pitch)
    }
  const optional = (id: string) =>
    input(id).value === '' && !input(id).validity.badInput ? null : input(id).valueAsNumber
  const submit = (save: boolean) => {
    try {
      const rule = {
        along: along.value === 'line',
        inverted: polarity.value === 'low',
        count: optional('pCount'),
        weak: optional('pWeak'),
        pitch: optional('pPitch'),
        tolerance: input('pTolerance').valueAsNumber,
        minValid: input('pValid').valueAsNumber,
      }
      const next = checkPattern(ds, { ...spec, rule })
      closeDrawer()
      apply(next)
      if (save) $('savePlan').click()
    } catch (e) {
      $('pError').hidden = false
      $('pError').textContent = message(e)
    }
  }
  $('pForm').onsubmit = e => {
    e.preventDefault()
    submit(false)
  }
  $('pSave').onclick = () => submit(true)
}

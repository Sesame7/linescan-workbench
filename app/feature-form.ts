import { $, btn, input, esc } from './ui.ts'
import { clamp, lineCount, check, type Bounds, type Scalar } from './model.ts'
import { areaSize } from './window.ts'
import { bindBox, boxFields, field, numeric, select } from './box-fields.ts'
import { checkedFeature, heightUnit, type FeatureSpec } from './feature.ts'
import { suggestedArea } from './feature-scan.ts'
import { checkSize, type Template } from './matcher.ts'
import type { Workspace } from './workspace.ts'

export function templatePreview(
  canvas: HTMLCanvasElement,
  t: Template,
  scan: boolean,
  reverse: boolean,
) {
  const w = Math.min(12, Math.floor(t.width / 2)),
    h = Math.min(12, Math.floor(t.height / 2))
  canvas.width = scan ? h : w
  canvas.height = scan ? w : h
  const ctx = canvas.getContext('2d')!
  for (const [i, v] of t.values.entries()) {
    const x = i % w,
      y = reverse ? h - 1 - Math.floor(i / w) : Math.floor(i / w)
    ctx.fillStyle = v === null ? '#2c6a60' : `hsl(0,0%,${50 + (v * 48) / 2047}%)`
    ctx.fillRect(scan ? y : x, scan ? x : y, 1, 1)
  }
  const ratio = scan ? t.height / t.width : t.width / t.height
  canvas.style.width = Math.max(8, Math.min(48, 48 * ratio)) + 'px'
  canvas.style.height = Math.max(8, Math.min(48, 48 / ratio)) + 'px'
}
const checkField = (id: string, label: string, active?: boolean) =>
  `<label class="pair"><input id="${id}" type="checkbox" ${active ? 'checked' : ''}>${label}</label>`
const spreadField = (spread?: boolean) => checkField('fSpread', '高度隔列采样', spread)
const signal = (v: Scalar) => (v === 'image' ? '灰度' : '高度')
export function suggestArea(ws: Workspace, b: Bounds) {
  const { ds } = ws
  const entire = { left: 0, top: 0, right: ds.cols, bottom: lineCount(ds) }
  if (areaSize(entire) <= suggestedArea) return entire
  const v = ws.grid!.view.area
  const area = {
    left: Math.min(v.left, b.left),
    right: Math.max(v.right, b.right),
    top: Math.min(v.top, b.top),
    bottom: Math.max(v.bottom, b.bottom),
  }
  if (areaSize(area) <= suggestedArea) return area
  const pad = 512
  return {
    left: Math.max(0, b.left - pad),
    top: Math.max(0, b.top - pad),
    right: Math.min(ds.cols, b.right + pad),
    bottom: Math.min(entire.bottom, b.bottom + pad),
  }
}
const errorBlock = '<p id="dError" role="alert" class="dWarning" hidden></p>'
export function captureForm(
  ws: Workspace,
  initial: Bounds,
  channel: Scalar,
  spread: boolean,
  change: (b: Bounds) => void,
  start: (sample?: boolean) => void,
) {
  const { ds, grid } = ws
  const channels =
    ws.mode === 'compare'
      ? field(
          '模板通道',
          '<select id="fChannel"><option value="image">灰度</option><option value="height">高度</option></select>',
        )
      : ''
  $('surfaceBody').innerHTML = `<form id="surfaceForm" novalidate>
 <div class="sBlock">${channels}${boxFields(ds, initial)}
 <div id="fSpreadField" hidden>${spreadField(spread)}</div>
 </div>${errorBlock}
 <button id="fLearn" class="solid rowButton" type="submit">提取选区模板</button>
 ${ds.presets === 'demo' && ws.mode === 'compare' ? '<button id="fExample" class="rowButton" type="button">使用示例模板</button>' : ''}</form>`
  const example = $('fExample')
  if (example) example.onclick = () => start(true)
  const source = () => (channels ? (select('fChannel').value as Scalar) : channel)
  const tune = () => ($('fSpreadField').hidden = source() !== 'height')
  if (channels) {
    select('fChannel').value = channel
    select('fChannel').onchange = tune
  }
  tune()
  const roi = bindBox(ds, () => grid!.view.area, change)
  $('surfaceForm').onsubmit = e => {
    e.preventDefault()
    start()
  }
  $('surfaceForm').oninput = () => ($('dError').hidden = true)
  return {
    box: roi.set,
    read() {
      const b = roi.read()
      checkSize(b.right - b.left, b.bottom - b.top)
      return { box: b, channel: source(), spread: input('fSpread').checked }
    },
  }
}

const optional = (id: string) => {
  const el = input(id)
  check(!el.validity.badInput, '限值无效')
  return el.value === '' ? null : el.valueAsNumber
}
export function featureForm(
  ws: Workspace,
  spec: FeatureSpec,
  source: Bounds,
  change: (b: Bounds) => void,
  start: () => void,
  retrain: () => void,
) {
  const { ds, grid } = ws
  const { model: m, channel } = spec
  const foot = spec.local ? spec.box : source
  const area = spec.local ? suggestArea(ws, foot) : spec.box
  const allowZ = !!ds.defaults.height
  const unit = heightUnit(ws.ruler.scaleValues)
  const modelLabel = signal(channel) + ' · ' + m.width + ' × ' + m.height
  $('surfaceBody').innerHTML = `<form id="surfaceForm" novalidate>
   <div class="sBlock">
    <div class="featureHeader"><canvas id="fPreview" aria-label="模板特征"></canvas><strong>${modelLabel}</strong><button type="button" id="fNew">重选模板</button></div>
    ${field('检索方式', '<select id="fMode"><option value="area">区域查找</option><option value="local">预定位置</option></select>')}
    <div id="fArea" class="sBlock">${boxFields(ds, area, lineCount(ds) * ds.cols > suggestedArea)}</div>
    <div id="fLocal" class="sChecks">
     <label>中心列${numeric('fCol', '中心列', foot.left + Math.floor(m.width / 2))}</label>
     <label>中心行${numeric('fLine', '中心行', foot.top + Math.floor(m.height / 2))}</label>
     <label>搜索半径 · px${numeric('fRadius', '搜索半径', spec.local ? spec.radius : 32)}</label>
     <label>允许偏移 · px${numeric('fShift', '允许偏移', spec.shift, 'placeholder="不限"')}</label>
    </div>
    <div class="sChecks">
      <label>最低相似度 · %${numeric('fMinimum', '最低相似度', spec.similarity, 'min="1" max="100"')}</label>
      <label id="fExpectedLabel">目标数量${numeric('fExpected', '目标数量', spec.expected, 'min="0" placeholder="仅计数"')}</label>
    </div>
    ${allowZ ? checkField('fHeight', '中心高差 · ' + esc(unit), !!spec.height) : ''}
    <div class="sChecks" id="fBand" hidden>
     <label>高差下限${numeric('fLow', '高差下限', spec.height?.low, 'placeholder="不限"')}</label>
     <label>高差上限${numeric('fHigh', '高差上限', spec.height?.high, 'placeholder="不限"')}</label>
    </div>
    <details class="featureMore" ${spec.reverse || spec.spread ? 'open' : ''}><summary>采集设置</summary>
      ${checkField('fReverse', '反向扫描模板', spec.reverse)}<div id="fSpreadField">${spreadField(spec.spread)}</div>
    </details>
   </div>
   ${errorBlock}
   <div class="sButtons"><button type="button" id="dSave" title="方案包含模板的归一化分区特征">保存模板方案</button><button type="submit" id="fRun" class="solid">查找部件</button></div>
 </form>`
  const mode = select('fMode')
  mode.value = spec.local ? 'local' : 'area'
  const local = () => mode.value === 'local'
  const height = () => allowZ && input('fHeight').checked
  const roi = bindBox(
    ds,
    () => grid!.view.area,
    b => {
      if (!local()) change(b)
    },
  )
  const nominal = () => {
    const left = input('fCol').valueAsNumber - Math.floor(m.width / 2)
    const top = input('fLine').valueAsNumber - Math.floor(m.height / 2)
    return { left, top, right: left + m.width, bottom: top + m.height }
  }
  const preview = () =>
    templatePreview(
      $<HTMLCanvasElement>('fPreview'),
      m,
      ws.settings.scan,
      input('fReverse').checked !== ws.settings.reverse,
    )
  const tune = () => {
    $('fArea').hidden = local()
    $('fLocal').hidden = !local()
    $('fExpectedLabel').hidden = local()
    $('fSpreadField').hidden = channel !== 'height' && !height()
    $('fBand').hidden = !height()
    const b = local() ? nominal() : roi.read()
    if (
      [b.left, b.right, b.top, b.bottom].every(Number.isSafeInteger) &&
      b.left >= 0 &&
      b.top >= 0 &&
      b.right <= ds.cols &&
      b.bottom <= lineCount(ds) &&
      b.left < b.right &&
      b.top < b.bottom
    )
      change(b)
    preview()
  }
  mode.onchange = tune
  input('fReverse').onchange = tune
  if (allowZ) input('fHeight').onchange = tune
  input('fCol').oninput = input('fLine').oninput = tune
  tune()
  $('fNew').onclick = retrain
  $('dSave').onclick = () => btn('savePlan').click()
  $('surfaceForm').onsubmit = e => {
    e.preventDefault()
    start()
  }
  $('surfaceForm').oninput = () => ($('dError').hidden = true)
  return {
    box(b: Bounds) {
      if (!local()) roi.set(b)
      else {
        const center = (a: number, z: number, n: number, max: number) =>
          String(clamp(Math.floor((a + z) / 2), Math.floor(n / 2), max - Math.ceil(n / 2)))
        input('fCol').value = center(b.left, b.right, m.width, ds.cols)
        input('fLine').value = center(b.top, b.bottom, m.height, lineCount(ds))
        tune()
      }
    },
    read: () =>
      checkedFeature(ds, {
        model: m,
        channel,
        local: local(),
        box: local() ? nominal() : roi.read(),
        radius: input('fRadius').valueAsNumber,
        similarity: input('fMinimum').valueAsNumber,
        expected: local() ? null : optional('fExpected'),
        shift: local() ? optional('fShift') : null,
        reverse: input('fReverse').checked,
        spread: input('fSpread').checked,
        height: height() ? { low: optional('fLow'), high: optional('fHigh') } : undefined,
      }),
  }
}

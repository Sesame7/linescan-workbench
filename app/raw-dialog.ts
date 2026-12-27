import { $, input, btn, fmt, comma, esc, bytes } from './ui.ts'
import { dimensions, previewRows, sameRaw, type Layout, type RawPreview } from './raw.ts'
import { lineKeys, integerTypes, type LineFields } from './raw-fields.ts'
import { isPacked, packed } from './packing.ts'
import { displayLabel } from './locale.ts'
import { canceled } from './client.ts'
import { message, quantiles, clamp, type Group } from './model.ts'
import { firstLayout as rawLayout, recipeText as planText } from './suite.ts'

function showPreview(p: RawPreview) {
  const { width, height, values, start } = p
  const canvas = $<HTMLCanvasElement>('rawPreview')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.createImageData(width, height)
  const finite = Array.from(values).filter(Number.isFinite)
  const { min, max, low, high } = quantiles(finite)
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (!Number.isFinite(v)) continue
    const gray = high === low ? 128 : Math.round(255 * clamp((v - low) / (high - low), 0, 1))
    pixels.data.fill(gray, i * 4, i * 4 + 3)
    pixels.data[4 * i + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  const span = finite.length ? fmt(min, 4) + ' – ' + fmt(max, 4) : '无有限数值'
  $('rawSample').textContent = `抽样行 ${comma(start)} – ${comma(start + height - 1)} · ${span}`
  $('rawThumb').style.visibility = ''
}

const fieldNames = { clock: '时间戳', encoder: '编码器', counter: '设备行号' }
const fieldSelect = (id: string) => $<HTMLSelectElement>('raw_' + id)
function fieldControls() {
  const choices = integerTypes
    .map(t => `<option value="${t}">${t[0] === 'u' ? 'UInt' : 'Int'}${Number(t[1]) * 8}</option>`)
    .join('')
  return `<details id="rawRecords"><summary>RAW 行记录</summary>
    <div class="rawField"><span></span><span>偏移（字节）</span><span>类型</span></div>
    ${lineKeys
      .map(
        k => `<div class="rawField">
      <label for="at_${k}">${fieldNames[k]}</label>
      <input type="number" min="0" id="at_${k}" placeholder="—">
      <select id="raw_${k}" aria-label="${fieldNames[k]} · ${'类型'}">${choices}</select></div>`,
      )
      .join('')}
    <label>字节序<select id="raw_little"><option value="le">小端</option><option value="be">大端</option></select></label>
    <label>时间单位<select id="raw_unit"><option value="us">µs</option><option value="ticks">刻度</option></select></label>
    </details>`
}
function setFields(fields?: LineFields) {
  fieldSelect('little').value = fields?.little === false ? 'be' : 'le'
  fieldSelect('unit').value = fields?.us === false ? 'ticks' : 'us'
  for (const k of lineKeys) {
    const f = fields?.[k]
    input('at_' + k).value = f ? String(f.at) : ''
    fieldSelect(k).value = f?.type ?? { clock: 'u8', encoder: 'i4', counter: 'u4' }[k]
  }
}
function readFields() {
  const fields: LineFields = {
    little: fieldSelect('little').value === 'le',
    us: fieldSelect('unit').value === 'us',
  }
  for (const k of lineKeys) {
    const el = input('at_' + k)
    if (el.value !== '' || el.validity.badInput)
      fields[k] = { at: el.valueAsNumber, type: fieldSelect(k).value as (typeof integerTypes)[number] }
  }
  return fields.clock || fields.encoder || fields.counter ? { fields } : {}
}
function byteCount(id: string) {
  const el = input(id)
  return el.validity.badInput ? NaN : Number(el.value)
}
export function rawDialog(
  group: Group,
  signal: AbortSignal,
  preview: (q: Layout) => Promise<RawPreview | undefined>,
  initial?: Layout,
  usePlan?: (text: string) => void,
) {
  const dlg = $<HTMLDialogElement>('rawDialog')
  const size = group.rawBytes!
  dlg.innerHTML = `<div class="drawerHead"><strong>读取 RAW</strong><span>${bytes(size)}</span></div>
  <div class="rawOptions">
    <div class="rawTitle">${esc(group.name)}</div>
    <label>每行像素<input id="rawWidth" type="number" min="1" value="${initial?.cols ?? 4096}"></label>
    <label>数值类型<select id="rawType"><optgroup label="整字节"><option value="u1">8 位无符号</option><option value="i1">8 位有符号</option><option value="u2">16 位无符号</option><option value="i2">16 位有符号</option><option value="u4">32 位无符号</option><option value="i4">32 位有符号</option><option value="f4">32 位浮点</option><option value="f8">64 位浮点</option></optgroup>
    <optgroup label="打包像素">${Object.entries(packed)
      .map(([key, name]) => `<option value="${key}">${displayLabel(name)}</option>`)
      .join('')}</optgroup></select></label>
    <label>用途<select id="rawMode"><option value="image">灰度图</option><option value="height">高度图</option></select></label>
    <details><summary id="rawLayout">字节序与填充</summary>
      <label>字节序<select id="rawEndian"><option value="le">小端</option><option value="be">大端</option></select></label>
      <label>文件头（字节）<input type="number" id="rawSkip" min="0" value="${initial?.skip ?? 0}"></label>
      <label>行前缀（字节）<input type="number" id="rawPrefix" min="0" value="${initial?.prefix ?? 0}"></label>
      <label>每行字节数<input type="number" id="rawStride" min="0" placeholder="自动" value="${initial?.stride || ''}"></label>
      ${fieldControls()}
    </details>
    <output id="rawResult"></output>
    <div id="rawThumb" hidden><canvas id="rawPreview" aria-label="RAW 局部预览"></canvas><span id="rawSample"></span></div>
    <input type="file" accept=".json" id="rawPlanFile" hidden>
    <div class="pair"><button id="rawLoadPlan">载入方案</button><button id="rawCancel">取消</button><button id="rawAccept" class="solid">打开</button></div>
  </div>`
  const type = $<HTMLSelectElement>('rawType'),
    endian = $<HTMLSelectElement>('rawEndian'),
    mode = $<HTMLSelectElement>('rawMode')
  type.value =
    initial?.format ?? (/\.f32$/i.test(group.name) ? 'f4' : /\.r16$/i.test(group.name) ? 'u2' : 'u1')
  mode.value = initial?.mode ?? (group.kind === 'height' || type.value !== 'u1' ? 'height' : 'image')
  endian.value = initial?.little === false ? 'be' : 'le'
  setFields(initial?.fields)
  const read = (): Layout => ({
    format: type.value as Layout['format'],
    cols: input('rawWidth').valueAsNumber,
    mode: mode.value as Layout['mode'],
    little: isPacked(type.value) || endian.value === 'le',
    skip: byteCount('rawSkip'),
    stride: byteCount('rawStride'),
    ...(byteCount('rawPrefix') !== 0 && { prefix: byteCount('rawPrefix') }),
    ...readFields(),
  })
  let timer = 0
  const validate = () => {
    window.clearTimeout(timer)
    $('rawThumb').hidden = true
    const fixed = isPacked(type.value) || type.value === 'u1' || type.value === 'i1'
    endian.parentElement!.hidden = fixed
    $('rawLayout').textContent = fixed ? '文件头与行填充' : '字节序与填充'
    try {
      const options = read(),
        current = revision
      const { cols, rows, step } = dimensions(size, options)
      $('rawThumb').style.visibility = 'hidden'
      $('rawThumb').hidden = false
      $('rawSample').textContent = '—'
      $('rawPreview').style.height = Math.max(18, Math.min(86, previewRows(rows, cols, step) * 3)) + 'px'
      $('rawResult').textContent =
        comma(cols) +
        ' × ' +
        comma(rows) +
        (cols * rows >= 10000 ? '   ·   ' + fmt((cols * rows) / 1e6, 2) + ' MP' : '')
      $('rawResult').classList.remove('error')
      btn('rawAccept').disabled = false
      timer = window.setTimeout(async () => {
        try {
          const result = await preview(options)
          if (current !== revision || signal.aborted || !dlg.open || !type.isConnected) return
          if (result) showPreview(result)
          else $('rawThumb').hidden = true
        } catch {
          if (current === revision && type.isConnected) $('rawThumb').hidden = true
          // Preview is optional. Opening performs complete validation.
        }
      }, 160)
    } catch (e) {
      $('rawResult').textContent = message(e)
      $('rawResult').classList.add('error')
      btn('rawAccept').disabled = true
    }
  }
  let plan: string | undefined
  let revision = 0
  const resetPlan = () => {
    revision++
    plan = undefined
    $('rawLoadPlan').textContent = '载入方案'
  }
  const planFile = input('rawPlanFile')
  dlg.oninput = e => {
    if (e.target === planFile) return
    resetPlan()
    validate()
  }
  $('rawLoadPlan').onclick = () => {
    input('rawPlanFile').value = ''
    input('rawPlanFile').click()
  }
  planFile.onchange = async () => {
    const file = planFile.files?.[0]
    planFile.value = ''
    if (!file) return
    resetPlan()
    const current = revision
    btn('rawAccept').disabled = true
    try {
      const text = await planText(file)
      if (revision !== current || !planFile.isConnected || signal.aborted || !dlg.open) return
      const q = rawLayout(text, size)
      input('rawWidth').value = String(q.cols)
      type.value = q.format
      mode.value = q.mode
      endian.value = q.little ? 'le' : 'be'
      input('rawSkip').value = String(q.skip)
      input('rawPrefix').value = String(q.prefix ?? 0)
      setFields(q.fields)
      input('rawStride').value = q.stride ? String(q.stride) : ''
      validate()
      plan = text
      $('rawLoadPlan').textContent = '更换方案'
    } catch (e) {
      if (revision === current && planFile.isConnected && dlg.open) {
        validate()
        $('rawResult').textContent = message(e)
        $('rawResult').classList.add('error')
      }
    }
  }
  validate()
  return new Promise<Layout>((resolve, reject) => {
    const done = () => {
      revision++
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      dlg.oncancel = dlg.oninput = dlg.onchange = dlg.onkeydown = null
      dlg.close()
      dlg.replaceChildren()
    }
    const cancel = () => {
      done()
      reject(canceled())
    }
    $('rawCancel').onclick = cancel
    dlg.oncancel = cancel
    btn('rawAccept').onclick = () => {
      const options = read()
      if (plan) {
        const template = rawLayout(plan, size)
        if (sameRaw(options, template)) usePlan?.(plan)
      }
      done()
      resolve(options)
    }
    dlg.onkeydown = e => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
        e.preventDefault()
        btn('rawAccept').click()
      }
    }
    signal.addEventListener('abort', cancel, { once: true })
    dlg.showModal()
    input('rawWidth').select()
  })
}

import { $, input, btn, fmt, comma, esc, bytes } from './ui.ts'
import { dimensions, type Layout } from './raw.ts'
import { canceled } from './client.ts'
import { message, type Group } from './model.ts'

export function rawDialog(group: Group, signal: AbortSignal, initial?: Layout) {
  const dlg = $<HTMLDialogElement>('rawDialog')
  const size = group.rawBytes!
  dlg.innerHTML = `<div class="drawerHead"><strong>读取 RAW</strong><span>${bytes(size)}</span></div>
  <div class="rawOptions">
    <div class="rawTitle">${esc(group.name)}</div>
    <label>每行像素<input id="rawWidth" type="number" min="1" value="${initial?.cols ?? 4096}"></label>
    <label>数值类型<select id="rawType"><option value="u1">8 位无符号</option><option value="u2">16 位无符号</option><option value="i2">16 位有符号</option><option value="u4">32 位无符号</option><option value="f4">32 位浮点</option><option value="f8">64 位浮点</option></select></label>
    <label>用途<select id="rawMode"><option value="image">灰度图</option><option value="height">高度图</option></select></label>
    <details><summary>字节序与填充</summary>
      <label>字节序<select id="rawEndian"><option value="le">小端</option><option value="be">大端</option></select></label>
      <label>文件头（字节）<input type="number" id="rawSkip" min="0" value="${initial?.skip ?? 0}"></label>
      <label>每行字节数<input type="number" id="rawStride" min="0" placeholder="自动" value="${initial?.stride || ''}"></label>
    </details>
    <output id="rawResult"></output>
    <div class="pair"><button id="rawCancel">取消</button><button id="rawAccept" class="solid">打开</button></div>
  </div>`
  const type = $<HTMLSelectElement>('rawType'),
    endian = $<HTMLSelectElement>('rawEndian'),
    mode = $<HTMLSelectElement>('rawMode')
  type.value =
    initial?.format ?? (/\.f32$/i.test(group.name) ? 'f4' : /\.r16$/i.test(group.name) ? 'u2' : 'u1')
  mode.value = initial?.mode ?? (group.kind === 'height' || type.value !== 'u1' ? 'height' : 'image')
  endian.value = initial?.little === false ? 'be' : 'le'
  const read = (): Layout => ({
    format: type.value as Layout['format'],
    cols: input('rawWidth').valueAsNumber,
    mode: mode.value as Layout['mode'],
    little: endian.value === 'le',
    skip: Number(input('rawSkip').value),
    stride: Number(input('rawStride').value),
  })
  const validate = () => {
    try {
      const { cols, rows } = dimensions(size, read())
      $('rawResult').textContent =
        comma(cols) + ' × ' + comma(rows) + '   ·   ' + fmt((cols * rows) / 1e6, 2) + ' MP'
      $('rawResult').classList.remove('error')
      btn('rawAccept').disabled = false
    } catch (e) {
      $('rawResult').textContent = message(e)
      $('rawResult').classList.add('error')
      btn('rawAccept').disabled = true
    }
  }
  dlg.oninput = validate
  dlg.onchange = validate
  validate()
  return new Promise<Layout>((resolve, reject) => {
    const done = () => {
      signal.removeEventListener('abort', cancel)
      dlg.oncancel = dlg.oninput = dlg.onchange = dlg.onkeydown = null
      dlg.close()
    }
    const cancel = () => {
      done()
      reject(canceled())
    }
    $('rawCancel').onclick = cancel
    dlg.oncancel = cancel
    btn('rawAccept').onclick = () => {
      const options = read()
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

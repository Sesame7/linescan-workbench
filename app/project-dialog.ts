import type { Project } from './project.ts'
import { displayLabel } from './locale.ts'
import { $, btn, esc, fmt, input } from './ui.ts'
import { canceled, fromPicker } from './client.ts'
import type { Input } from './model.ts'
import { checkedScale } from './scale.ts'
import { names } from './suite.ts'
import { checkedNotes } from './notes.ts'
import { offerAttachments, type Selection } from './project-attachments.ts'

const axes = { column: '列', pitch: '行', x: 'X', z: 'Z', xyz: 'XYZ' }
const modes = { passes: '两次过车', height: '高度', cloud: '三维', image: '图像', compare: '双通道' }
function summary(p: Project) {
  const scales = checkedScale(p.scale)
  const data = Object.entries(scales).map(([k, v]) => axes[k as keyof typeof axes] + ' ' + fmt(v, 8))
  const labels: string[] = []
  if (p.ruler) labels.push('测量')
  if (p.flat) labels.push('平场')
  if (p.plot) labels.push(p.plot.kind === 'region' ? '选区' : '剖面')
  const mode = Object.hasOwn(modes, p.mode) ? modes[p.mode] : ''
  const task = p.plan?.action?.kind
  const row = (k: string, v: string) => '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>'
  const n = checkedNotes(p.notes).length
  return [
    row('视图', [mode, ...labels].join(' · ')),
    data.length ? row('标定 · mm', data.join(' · ')) : '',
    task && Object.hasOwn(names, task) ? row('重新运行', names[task]) : '',
    Array.isArray(p.batch?.tasks) ? row('组合方案', p.batch.tasks.length + ' 项') : '',
    n ? row('标注', n + ' 条') : '',
  ].join('')
}
type Action = 'save' | 'locate' | 'restore'
export function projectDialog(p: Project, action: Action, signal: AbortSignal, data?: Selection) {
  const dialog = $<HTMLDialogElement>('projectDialog')
  const saving = action === 'save',
    pick = action === 'locate'
  const title = saving ? '保存工程' : pick ? '选择对应的原始数据' : '恢复工程'
  const primary = pick ? '选择文件' : saving ? '保存' : '核对并恢复'
  const info = !saving && p.notes?.length ? '标注将与当前记录合并。' : ''
  dialog.innerHTML = `<div class="drawerHead"><strong id="projectTitle">${title}</strong></div>
   <div class="rawOptions">
     <div class="rawTitle">${esc([p.source.folder, p.sample ? displayLabel(p.source.name) : p.source.name].filter(Boolean).join(' / '))}</div>
     <dl id="projectSummary">${summary(p)}</dl>
     ${data ? '<div id="projectFiles"></div>' : ''}
     ${info ? '<p>' + info + '</p>' : ''}
     <div class="pair"><button id="projectCancel">取消</button>
       ${pick ? '<button id="projectFolder">文件夹</button>' : ''}
       <button class="solid" id="projectAccept">${primary}</button></div>
   </div>`
  const attached = data ? offerAttachments(p, data) : undefined
  return new Promise<{ items?: Input[]; groups?: number[] }>((resolve, reject) => {
    const close = (ok = false, items?: Input[]) => {
      signal.removeEventListener('abort', cancel)
      dialog.oncancel = null
      dialog.close()
      dialog.replaceChildren()
      if (ok) resolve({ items, groups: attached?.() })
      else reject(canceled())
    }
    const cancel = () => close()
    function browse(folder: boolean) {
      const file = input(folder ? 'directoryDialog' : 'fileDialog').cloneNode() as HTMLInputElement
      file.removeAttribute('id')
      file.onchange = () => {
        if (!file.isConnected) return
        const files = fromPicker(file)
        file.remove()
        if (files.length) close(true, files)
      }
      file.oncancel = () => file.remove()
      dialog.append(file)
      file.click()
    }
    btn('projectCancel').onclick = cancel
    btn('projectAccept').onclick = () => (pick ? browse(false) : close(true))
    if (pick) btn('projectFolder').onclick = () => browse(true)
    dialog.oncancel = e => {
      e.preventDefault()
      cancel()
    }
    dialog.showModal()
    btn('projectAccept').focus()
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
  })
}

import { $, btn, esc, icon, input, download, toast, all, modalTask } from './ui.ts'
import { check, message, type Methods } from './model.ts'
import type { Workspace } from './workspace.ts'
import { closeDrawer, onDrawer, showDrawer } from './shell.ts'
import { aborted } from './client.ts'
import { position, describeFocus, locateNote } from './note-view.ts'
import { maskPanel } from './mask-ui.ts'
import {
  checkedContext,
  checkedNotes,
  choiceFor,
  originOf,
  notesFile,
  readNotes,
  notesCSV,
  coco,
  isBox,
  decisions,
  type Note,
  type Decision,
  type Focus,
} from './notes.ts'

type Change = (args: Methods['open']['args']) => Promise<Workspace | undefined>
// One in-memory notebook for this tab. Receiving another acquisition leaves it intact.
let list: Note[] = []
let dirty = false,
  filter = ''
let selected: Note | undefined
let undo: { item: Note; pos: number } | undefined
function preventLoss(e: BeforeUnloadEvent) {
  e.preventDefault()
  e.returnValue = true
}
function replace(next: Note[], edited: boolean) {
  list = next
  dirty = edited
  if (edited) window.addEventListener('beforeunload', preventLoss)
  else window.removeEventListener('beforeunload', preventLoss)
}
// Identical filenames and sizes can occur in different jobs. A note only
// belongs to imports where it was created, explicitly loaded or verified.
type Owner = Workspace['client']
const attached = new WeakMap<Note, WeakSet<Owner>>()
function attach(n: Note, owner: Owner) {
  const jobs = attached.get(n) ?? new WeakSet<Owner>()
  jobs.add(owner)
  attached.set(n, jobs)
}
export function projectNotes(ws: Workspace) {
  return list.filter(n => attached.get(n)?.has(ws.client))
}
export function mergedNotes(notes: Note[], owner: Owner) {
  if (!notes.length) return
  const keys = new Map(checkedNotes(list).map((n, i) => [JSON.stringify(n), list[i]]))
  const next = list.slice()
  const related = checkedNotes(notes).map(n => {
    const key = JSON.stringify(n)
    const found = keys.get(key)
    if (found) return found
    keys.set(key, n)
    next.push(n)
    return n
  })
  notesFile(next)
  return () => {
    for (const n of related) attach(n, owner)
    replace(next, dirty)
    filter = ''
    undo = selected = undefined
  }
}
export function markNotesSaved(notes: Note[]) {
  if (
    dirty &&
    notes.length === list.length &&
    JSON.stringify(notes) === JSON.stringify(checkedNotes(list))
  )
    replace(list, false)
}
const options = () =>
  Object.entries(decisions)
    .map(([k, v]) => `<option value="${k}">${v}</option>`)
    .join('')
function sourceName(ws: Workspace, { source }: Note) {
  const shown = ws.index.groups.find(
    g => g.displayName && g.name === source.name && g.size === source.bytes,
  )
  return [source.folder, shown?.displayName ?? source.name].filter(Boolean).join(' / ')
}
const editIcon = (i: number) =>
  `<button class="icon" data-edit-note="${i}" aria-label="编辑标注" title="编辑标注">${icon('edit')}</button>`

export function openNotes(
  ws: Workspace,
  change: Change,
  incoming?: Note[],
  force = false,
  showMask = false,
) {
  const owner = $('notesOpen')
  if (incoming) {
    if (dirty && !confirm('当前标注尚未保存，确定用载入的标注替换？')) return
    for (const n of incoming) {
      try {
        choiceFor(n.source, ws.index.groups)
        attach(n, ws.client)
      } catch {}
    }
    replace(incoming, false)
    selected = undo = undefined
    filter = ''
    force = true
  }
  if (onDrawer(owner) && !force) {
    closeDrawer()
    return
  }
  const again = () => openNotes(ws, change, undefined, true)
  let first: Focus | undefined
  try {
    first = position(ws)
  } catch (e) {
    toast(message(e))
  }
  const count = list.length
  if (!count) filter = ''
  const rows = list
    .map((n, i) => {
      if (filter && n.status !== filter) return ''
      const main = `<b>${esc(n.label)}</b><em data-status="${n.status}">${decisions[n.status]}</em>`
      const detail = `<small>${esc(sourceName(ws, n))}</small><small>${esc(describeFocus(n.focus))}${Object.keys(n.scale).length ? ' · 含标定' : ''}</small>`
      const reading = n.reading ? `<span>记录值 · ${esc(n.reading)}</span>` : ''
      const comment = n.comment ? `<span>${esc(n.comment)}</span>` : ''
      return `<div class="noteItem" data-selected="${n === selected}">
      <button class="noteTarget" data-locate-note="${i}" title="恢复设置并定位">${main}${detail}${n === selected ? reading + comment : ''}</button>
      ${editIcon(i)}</div>`
    })
    .join('')
  const names = {
    box: '记录选区',
    row: '记录截面',
    path: '记录剖线',
    pin: '记录位置',
    cloud: '记录点云',
  }
  const label = first ? (ws.ruler.caption ? '记录测量' : names[first.kind]) : '框选标注'
  const boxAvailable = !!ws.grid && ws.ds.kind !== 'profile'
  showDrawer(
    owner,
    '标注' + (count ? ' · ' + count : '') + (dirty ? ' *' : ''),
    `<div class="noteTools">
    <button id="noteAdd" class="solid">${icon('plus')}${label}</button>
    ${boxAvailable && first && first.kind !== 'box' ? `<button class="icon" id="noteBox" title="框选标注" aria-label="框选标注">${icon('roi')}</button>` : ''}
    <button class="icon" id="noteLoad" aria-label="载入标注" title="载入标注">${icon('folder')}</button>
    <input type="file" id="noteFile" hidden accept=".json"/>
    ${count || dirty ? `<button class="icon" id="noteSave" aria-label="保存标注 JSON" title="保存标注 JSON">${icon('save')}</button>` : ''}
  </div>
  ${ws.ds.annotation ? '<div id="maskPanel"></div>' : ''}
  ${undo ? `<button id="noteUndo">${icon('undo')}撤销删除</button>` : ''}
  ${
    count
      ? `<div class="noteTools small">
    <select id="noteFilter" aria-label="复核状态"><option value="">全部</option>${options()}</select>
    <button id="noteCSV">CSV</button>${list.some(isBox) ? '<button id="noteCoco" title="仅导出已确认的图像异常框">COCO</button>' : ''}
  </div><div id="noteItems">${rows || '<p>此状态下暂无标注</p>'}</div>`
      : ''
  }`,
    true,
  )
  const file = input('noteFile')
  void maskPanel(ws, change, target => openNotes(target, change, undefined, true, true), showMask)
  $('noteLoad').onclick = () => file.click()
  file.onchange = async () => {
    const item = file.files?.[0]
    if (!item) return
    try {
      const notes = await readNotes(item)
      if (!ws.signal.aborted) openNotes(ws, change, notes)
    } catch (e) {
      toast(message(e))
    }
    file.value = ''
  }
  const draw = () => {
    const channel = ws.settings.image ? 'image' : 'height'
    if (ws.mode === 'cloud' || ws.mode === 'passes') ws.setMode(channel)
    ws.measure!.show('region')
    if (innerWidth < 760) closeDrawer()
    else again()
  }
  if ($('noteBox')) $('noteBox').onclick = draw
  $('noteAdd').onclick = () => {
    try {
      const f = position(ws) ?? first
      if (!f) {
        draw()
        return
      }
      edit(ws, again, f)
    } catch (e) {
      toast(message(e))
    }
  }
  if (undo)
    $('noteUndo').onclick = () => {
      if (!undo) return
      const next = list.slice()
      next.splice(undo.pos, 0, undo.item)
      undo = undefined
      replace(next, true)
      again()
    }
  if ($('noteSave'))
    $('noteSave').onclick = () => {
      try {
        download(notesFile(list), 'inspection.lsw-notes.json')
        replace(list, false)
        again()
      } catch (e) {
        toast(message(e))
      }
    }
  if (!count) return
  const select = $<HTMLSelectElement>('noteFilter')
  select.value = filter
  select.onchange = () => {
    filter = select.value
    again()
  }
  $('noteCSV').onclick = () => download(notesCSV(list), 'inspection-notes.csv')
  if ($('noteCoco'))
    $('noteCoco').onclick = () => {
      try {
        download(
          new Blob([JSON.stringify(coco(list)) + '\n'], { type: 'application/json' }),
          'instances.json',
        )
      } catch (e) {
        toast(message(e))
      }
    }
  for (const b of all('[data-edit-note]'))
    b.onclick = () => {
      const n = list[Number(b.dataset.editNote)]
      edit(ws, again, n.focus, n)
    }
  for (const b of all('[data-locate-note]'))
    b.onclick = async () => {
      const n = list[Number(b.dataset.locateNote)]
      try {
        const next = await change({ ...choiceFor(n.source, ws.index.groups), verifyNote: n })
        if (!next || next.signal.aborted) return
        attach(n, next.client)
        selected = n
        locateNote(next, n)
        if (innerWidth >= 760) openNotes(next, change, undefined, true)
      } catch (e) {
        toast(message(e))
      }
    }
  $('noteItems').querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' })
}

function edit(ws: Workspace, again: () => void, focus: Focus, item?: Note) {
  const dialog = $<HTMLDialogElement>('noteDialog')
  const context =
    item ?? checkedContext({ settings: ws.settings, scale: ws.ruler.scaleValues, focus }, ws.ds)
  const reading = item?.reading ?? ws.ruler.caption
  const name = item ? sourceName(ws, item) : (ws.ds.displayName ?? ws.ds.name)
  const tags = [...new Set(list.map(n => n.label))]
  dialog.innerHTML = `<div class="drawerHead"><strong>${item ? '编辑标注' : '添加标注'}</strong></div>
  <form class="rawOptions">
    <div class="rawTitle">${esc(name)}<br>${esc(describeFocus(focus))}</div>
    ${reading ? `<div class="noteReading">记录值 · ${esc(reading)}</div>` : ''}
    <label>类别<input id="noteLabel" type="text" autocomplete="off" required maxlength="80" list="noteLabels" value="${esc(item?.label ?? '')}"></label>
    <datalist id="noteLabels">${tags.map(t => `<option value="${esc(t)}"></option>`).join('')}</datalist>
    <label>复核<select id="noteStatus">${options()}</select></label>
    <textarea id="noteComment" aria-label="备注" rows="3" placeholder="备注" maxlength="2048">${esc(item?.comment ?? '')}</textarea>
    <output id="noteError" hidden></output>
    <div class="pair">
      ${item ? '<button type="button" id="noteRemove">删除</button>' : ''}
      <button type="button" id="noteCancel">取消</button>
      <button type="submit" id="noteCommit" class="solid">${item ? '更新' : '添加'}</button>
    </div>
  </form>`
  const select = $<HTMLSelectElement>('noteStatus')
  select.value = item?.status ?? 'review'
  const { close, signal: modal } = modalTask(dialog, ws.signal)
  $('noteCancel').onclick = close
  if (item)
    $('noteRemove').onclick = () => {
      undo = { item, pos: list.indexOf(item) }
      replace(
        list.filter(n => n !== item),
        true,
      )
      if (selected === item) {
        selected = undefined
        const scene = ws.scene,
          f = item.focus
        if (scene && f.kind === 'cloud') {
          if (scene.notePoints === item.coordinates) scene.notePoints = undefined
          if (f.ids.length === 1 && scene.pinned?.id === f.ids[0]) scene.unpin()
          scene.drawMeasures()
        }
      }
      close()
      again()
    }
  const form = dialog.querySelector('form')!
  form.onsubmit = async e => {
    e.preventDefault()
    const error = $('noteError'),
      submit = btn('noteCommit')
    if (submit.disabled) return
    submit.disabled = true
    try {
      const label = input('noteLabel').value.trim(),
        comment = $<HTMLTextAreaElement>('noteComment').value.trim()
      check(label.length, '请输入标注类别')
      const status = select.value as Decision
      const proof =
        item ??
        (await ws.client.call('evidence', context, modal, done => {
          submit.textContent = done + '%'
        }))
      if (modal.aborted) return
      const n: Note = {
        ...context,
        ...proof,
        label,
        comment,
        status,
        reading,
        source: item?.source ?? originOf(ws.ds, ws.args),
      }
      const next = item ? list.map(t => (t === item ? n : t)) : [n, ...list]
      notesFile(next)
      if (item) attached.set(n, attached.get(item) ?? new WeakSet())
      else attach(n, ws.client)
      undo = undefined
      filter = ''
      selected = n
      replace(next, true)
      close()
      again()
    } catch (err) {
      if (aborted(err)) return
      error.textContent = message(err)
      error.hidden = false
      error.className = 'error'
      submit.textContent = item ? '更新' : '添加'
      submit.disabled = false
    }
  }
  dialog.showModal()
  input('noteLabel').focus()
}

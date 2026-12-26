import { Client, aborted, fromPicker, readDrop } from './client.ts'
import { message, type Methods, type Index, type Input } from './model.ts'
import { $, q, all, input, drawMark, setupIcons, toast } from './ui.ts'
import { about, bindMenus, closeMenu, closeDrawer, listGroups, title } from './shell.ts'
import { Workspace } from './workspace.ts'
import { rawDialog } from './raw-dialog.ts'

type Choice = Methods['open']['args']
let current: Workspace | undefined
let loadToken: AbortController | undefined
function stopLoading() {
  loadToken?.abort()
  loadToken = undefined
  $('loading').hidden = true
}
function beginLoading(label: string) {
  closeDrawer()
  closeMenu()
  stopLoading()
  const token = new AbortController()
  loadToken = token
  $('toast').hidden = true
  q('#loading span').textContent = label
  $('loading').hidden = false
  return token
}
function unload() {
  closeMenu()
  closeDrawer()
  stopLoading()
  current?.client.close()
  current?.destroy()
  current = undefined
  title()
}
async function choose(client: Client, index: Index, args: Choice, token: AbortController) {
  const group = index.groups[args.id]
  if (group.rawBytes && !args.raw) {
    $('loading').hidden = true
    const raw = await rawDialog(
      group,
      token.signal,
      current?.client === client && current.ds.id === args.id ? current.args.raw : undefined,
    )
    if (token.signal.aborted) return
    args = { ...args, raw }
    $('loading').hidden = false
  }
  const ds = await client.call('open', args, token.signal)
  if (token.signal.aborted) return
  if (current) {
    current.destroy()
    if (current.client !== client) current.client.close()
  }
  title(ds, index.groups.length)
  current = new Workspace(client, index, ds, args, a => void change(a))
}
async function change(args: Choice) {
  if (!current) return
  const token = beginLoading('读取数据')
  try {
    await choose(current.client, current.index, args, token)
  } catch (err) {
    if (!aborted(err)) toast(message(err), 6000)
  } finally {
    if (loadToken === token) stopLoading()
  }
}
async function open(source: Input[] | 'demo' | 'reference' | 'gauge' | DataTransfer) {
  const token = beginLoading('整理文件')
  let client: Client | undefined
  try {
    const demo = source === 'demo'
    const reference = source === 'reference'
    const gauge = source === 'gauge'
    const items =
      demo || reference || gauge
        ? []
        : Array.isArray(source)
          ? source
          : await readDrop(source as DataTransfer, token.signal)
    client = new Client(demo)
    const index = await client.call('index', { items, demo, reference, gauge }, token.signal)
    q('#loading span').textContent = '读取数据'
    let firstError = ''
    for (const group of index.groups) {
      if (group.id >= 3)
        q('#loading span').textContent = '读取数据 · ' + (group.id + 1) + ' / ' + index.groups.length
      try {
        await choose(client, index, { id: group.id }, token)
        if (firstError && !token.signal.aborted) toast('已跳过无法读取的文件，可在数据列表中重试')
        return
      } catch (error) {
        if (aborted(error) || group.rawBytes) throw error
        firstError ||= message(error)
      }
    }
    throw new Error(firstError || '未找到可读取的数据')
  } catch (err) {
    if (!aborted(err)) toast(message(err), 7000)
  } finally {
    if (client !== current?.client) client?.close()
    if (loadToken === token) stopLoading()
  }
}
function picker(id: string) {
  const el = input(id)
  el.value = ''
  el.click()
}
setupIcons()
drawMark()
bindMenus(id => {
  if (!current) return
  if (id === 'sets') listGroups(current.index, current.ds.id, i => void change({ id: i }))
  else current.prepare(id)
})
for (const button of all('[data-open]'))
  button.onclick = () => {
    closeMenu()
    if (button.dataset.open === 'demo') void open('demo')
    else if (button.dataset.open === 'reference') void open('reference')
    else if (button.dataset.open === 'gauge') void open('gauge')
    else picker(button.dataset.open === 'folder' ? 'directoryDialog' : 'fileDialog')
  }
for (const el of [input('fileDialog'), input('directoryDialog')])
  el.onchange = () => {
    const files = fromPicker(el)
    el.value = ''
    if (files.length) void open(files)
  }
$('unload').onclick = unload
$('cancel').onclick = stopLoading
$('info').onclick = () => {
  if (current) current.info()
  else about()
}
let dragLevel = 0
const containsFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
window.addEventListener('dragenter', e => {
  if (containsFiles(e)) {
    e.preventDefault()
    dragLevel++
    $('dropLayer').hidden = false
  }
})
window.addEventListener('dragover', e => {
  if (containsFiles(e)) {
    e.preventDefault()
    e.dataTransfer!.dropEffect = 'copy'
  }
})
window.addEventListener('dragleave', () => {
  dragLevel = Math.max(0, dragLevel - 1)
  if (dragLevel === 0) $('dropLayer').hidden = true
})
window.addEventListener('drop', e => {
  e.preventDefault()
  dragLevel = 0
  $('dropLayer').hidden = true
  if (e.dataTransfer && containsFiles(e)) void open(e.dataTransfer)
})
document.addEventListener('keydown', e => {
  if (e.defaultPrevented) return
  if (e.key === 'Escape' && loadToken) {
    stopLoading()
    return
  }
  if (loadToken) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
    e.preventDefault()
    picker(e.shiftKey ? 'directoryDialog' : 'fileDialog')
    return
  }
  if (
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLSelectElement
  )
    return
  const key = e.key.toLowerCase()
  if (key === 'i') {
    $('info').click()
    return
  }
  if (!current) return
  if (key === '[' || key === ']') {
    const id = current.ds.id + (key === '[' ? -1 : 1)
    if (current.index.groups[id]) void change({ id })
  } else if (current.key(key)) e.preventDefault()
})

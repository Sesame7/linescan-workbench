import type { Acquisition } from './provenance.ts'
import { Client, aborted, fromPicker, readDrop } from './client.ts'
import { message, projectArchive, type Methods, type Index, type Input } from './model.ts'
import { $, q, all, input, drawMark, setupIcons, toast, download } from './ui.ts'
import { about, bindMenus, closeMenu, closeDrawer, listGroups, title } from './shell.ts'
import { Workspace } from './workspace.ts'
import { rawDialog } from './raw-dialog.ts'
import { readPlan } from './plan.ts'
import {
  recipeText as planText,
  firstLayout as rawLayout,
  coordinateMode,
  isSuite,
  isCalibration,
  readNext,
  titleOf,
  type Item,
} from './suite.ts'
import { readCalibration } from './standard-file.ts'
import { openStandards } from './standard-ui.ts'
import { previewPlan, savePlan, applyPlan, currentPlan } from './plan-ui.ts'
import { openBatch } from './batch-ui.ts'
import { openNotes, mergedNotes } from './notes-ui.ts'
import { readNotes, choiceFor } from './notes.ts'
import { checkedProject, readProject, type Project } from './project.ts'
import { saveProject, restoreProject } from './project-view.ts'
import { projectDialog } from './project-dialog.ts'
import { lineDialog } from './line-ui.ts'
import { simulationDialog } from './simulation-ui.ts'

type Choice = Methods['open']['args']
let current: Workspace | undefined
type ReturnPath = { client: Client; index: Index; args: Choice; target: Choice; generator: Item }
let returnPath: ReturnPath | undefined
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
  returnPath?.client.close()
  returnPath = undefined
  current?.destroy()
  current = undefined
  title()
}
const verification = (token: AbortController) => (done: number, total: number) => {
  if (loadToken === token)
    q('#loading span').textContent = '核对数据 · ' + Math.round((done * 100) / total) + '%'
}
async function choose(
  client: Client,
  index: Index,
  args: Choice,
  token: AbortController,
  plan?: string,
  project?: Project,
  back?: ReturnPath,
) {
  const group = index.groups[args.id]
  if (group.rawBytes && !args.raw) {
    $('loading').hidden = true
    const raw =
      plan !== undefined
        ? rawLayout(plan, group.rawBytes)
        : await rawDialog(
            group,
            token.signal,
            layout => client.call('rawPreview', { id: group.id, layout }, token.signal),
            current?.client === client && current.ds.id === args.id ? current.args.raw : undefined,
            text => (plan = text),
          )
    if (token.signal.aborted) return
    args = { ...args, raw }
    $('loading').hidden = false
  }
  let merge: (() => void) | undefined
  if (project) args = { ...args, verifyProject: project.digest }
  const ds = await client.call(
    'open',
    args,
    token.signal,
    project ? verification(token) : undefined,
    ds => {
      if (!project) return
      project = checkedProject(project, ds)
      merge = mergedNotes(project.notes, client)
    },
  )
  if (token.signal.aborted) return
  const pageStyle =
    !project &&
    !args.verifyNote &&
    current?.client === client &&
    ds.pointPage &&
    ds.pointPage.file === current.ds.pointPage?.file
      ? current.scene
      : undefined
  if (current) {
    current.destroy()
    if (current.client !== client) {
      if (current.client !== back?.client) current.client.close()
      if (returnPath && returnPath.client !== client) returnPath.client.close()
      returnPath = back
    }
  }
  $('batchLabelOpen').textContent = returnPath ? '返回批检' : '批量检测'
  title(ds, index.groups.length)
  current = new Workspace(
    client,
    index,
    ds,
    { ...args, verifyNote: undefined, verifyProject: undefined, locatePoint: undefined },
    a => void change(a),
    project,
  )
  if (pageStyle) current.scene?.continuePage(pageStyle)
  if (ds.locatedPoint) current.scene?.pin(ds.locatedPoint)
  if (returnPath) {
    const origin = returnPath,
      output = current
    current.inspectSource = acquisition => void resumeBatch(output, origin, acquisition)
  }
  current.openDerived = (file, preferred) => void open([{ path: file.name, file }], preferred)
  if (project) {
    merge?.()
    restoreProject(current, project)
  }
  if (plan !== undefined) {
    try {
      loadRecipe(current, plan)
    } catch (e) {
      toast(message(e))
    }
  }
}
function loadRecipe(ws: Workspace, plan: string) {
  if (isCalibration(plan)) {
    const data = readCalibration(ws.ds, plan)
    openStandards(
      ws.ds,
      ws.ruler.standards,
      data.scale,
      {},
      s => {
        ws.closeTools()
        ws.ruler.setScale(s)
        ws.apply(false)
      },
      data.book,
    )
  } else if (isSuite(plan)) openBatch(ws, follow, plan)
  else previewPlan(ws, plan)
}
async function openResult(source: Workspace, args: Choice, generator: Item) {
  const token = beginLoading('生成检测数据')
  let client: Client | undefined
  try {
    const file = await source.client.call(
      'regenerate',
      { args, plan: generator.plan },
      token.signal,
      (n, total) => {
        if (loadToken === token)
          q('#loading span').textContent = '生成检测数据 · ' + Math.round((n * 100) / total) + '%'
      },
    )
    client = new Client()
    const index = await client.call('index', { items: [{ path: file.name, file }] }, token.signal)
    await choose(client, index, { id: 0 }, token, undefined, undefined, {
      client: source.client,
      index: source.index,
      args: source.args,
      target: args,
      generator,
    })
    if (!token.signal.aborted) return current
  } catch (e) {
    if (!aborted(e)) toast(message(e))
  } finally {
    if (client !== current?.client) client?.close()
    if (loadToken === token) stopLoading()
  }
}
async function resumeBatch(source: Workspace, back: ReturnPath, locate?: Acquisition) {
  const token = beginLoading('返回批检')
  try {
    let item: Item | undefined
    if (!locate && source.hasCurrentPlan) {
      try {
        const plan = currentPlan(source)
        item = { plan, name: titleOf(plan), from: 1 }
      } catch (e) {
        toast(message(e))
      }
    }
    await choose(back.client, back.index, locate ? back.target : back.args, token)
    if (token.signal.aborted || current?.client !== back.client) return
    if (locate) {
      const ds = current.ds
      const plan = readPlan(JSON.stringify(back.generator.plan), ds)
      const line = locate.line ?? (locate.frame - ds.first) * ds.rows
      applyPlan(current, plan, line)
    } else openBatch(current, follow, undefined, { generator: back.generator, item })
  } catch (e) {
    if (!aborted(e)) toast(message(e))
  } finally {
    if (loadToken === token) stopLoading()
  }
}
async function follow(
  args: Choice,
  t?: Item,
  line?: number,
  audit?: import('./scores.ts').ReviewFilter,
  generator?: Item,
) {
  if (!current) return
  const source = current
  const next = generator ? await openResult(source, args, generator) : await change(args)
  if (!next || !t) return
  try {
    const p = generator ? readNext(t.plan, next.ds) : readPlan(JSON.stringify(t.plan), next.ds)
    applyPlan(next, p, line, audit)
  } catch (e) {
    toast(message(e))
  }
}
async function change(args: Choice) {
  if (!current) return
  const token = beginLoading('读取数据')
  try {
    await choose(current.client, current.index, args, token)
    if (!token.signal.aborted) return current
  } catch (err) {
    if (!aborted(err)) toast(message(err), 6000)
  } finally {
    if (loadToken === token) stopLoading()
  }
}
async function open(
  source: Input[] | 'demo' | 'reference' | 'gauge' | 'strip' | DataTransfer,
  preferred?: string,
) {
  const token = beginLoading('整理文件')
  let client: Client | undefined
  try {
    const demo = source === 'demo'
    const reference = source === 'reference'
    const gauge = source === 'gauge'
    const strip = source === 'strip'
    let items =
      demo || reference || gauge || strip
        ? []
        : Array.isArray(source)
          ? source
          : await readDrop(source as DataTransfer, token.signal)
    const projects = items.filter(
      i =>
        (projectArchive.test(i.path) || /\.lsw-project\.json$/i.test(i.path)) && i.path === i.file.name,
    )
    if (projects.length) {
      if (projects.length > 1) throw Error('请一次打开一份工程')
      const file = projects[0].file
      let packed: { project: Blob; index: Index } | undefined
      if (projectArchive.test(file.name)) {
        if (items.length !== 1) throw Error('请单独打开工程包')
        client = new Client()
        packed = await client.call('unpackProject', { file }, token.signal, verification(token))
      }
      const project = await readProject(packed?.project ?? file)
      if (token.signal.aborted) return
      items = items.filter(i => i !== projects[0])
      if (items.some(i => /\.lsw(?:-[a-z]+)?\.json$/i.test(i.path) && i.path === i.file.name))
        throw Error('请将工程与其他配置文件分开打开')
      const sample = project.sample
      if (sample && (items.length || packed)) throw Error('内置样件的工程请单独打开')
      let reuse: Workspace | undefined
      if (!packed && current && !sample && !items.length) {
        try {
          choiceFor(project.source, current.index.groups, '工程')
          reuse = current
        } catch {}
      }
      const locate = !packed && !sample && !items.length && !reuse
      const { items: selected } = await projectDialog(
        project,
        locate ? 'locate' : 'restore',
        token.signal,
      )
      if (token.signal.aborted) return
      if (selected) items = selected
      client ??= reuse?.client ?? new Client(sample === 'demo')
      const index =
        packed?.index ??
        reuse?.index ??
        (await client.call(
          'index',
          {
            items,
            demo: sample === 'demo',
            strip: sample === 'strip',
            reference: sample === 'reference',
            gauge: sample === 'gauge',
          },
          token.signal,
        ))
      const args = choiceFor(project.source, index.groups, '工程')
      await choose(client, index, args, token, undefined, project)
      return
    }
    const notes = items.filter(i => /\.lsw-notes\.json$/i.test(i.path) && i.path === i.file.name)
    if (notes.length > 1) throw Error('每次只能载入一份标注文件')
    const notebook = notes.length ? await readNotes(notes[0].file) : undefined
    if (token.signal.aborted) return
    if (notebook) {
      items = items.filter(i => i !== notes[0])
      if (!items.length) {
        if (!current) throw Error('请先打开标注对应的数据')
        openNotes(current, change, notebook)
        return
      }
    }
    const plans = items.filter(i => /\.lsw(?:-cal)?\.json$/i.test(i.path) && i.path === i.file.name)
    if (notebook && plans.length) throw Error('请分开载入标注和方案或标定')
    let plan: string | undefined
    if (plans.length > 1) throw new Error('每次只能载入一个检测方案或标定文件')
    if (plans.length === 1 || (items.length === 1 && /\.json$/i.test(items[0].file.name))) {
      plan = await planText((plans[0] ?? items[0]).file)
      if (token.signal.aborted) return
      if (items.length === 1) {
        if (!current) throw new Error('请先打开要检测的数据')
        loadRecipe(current, plan)
        return
      }
      items = items.filter(i => i !== plans[0])
    }
    client = new Client(demo)
    const index = await client.call('index', { items, demo, reference, gauge, strip }, token.signal)
    q('#loading span').textContent = '读取数据'
    let firstError = ''
    const first = preferred && index.groups.find(g => g.name === preferred)
    const order = first ? [first, ...index.groups.filter(g => g !== first)] : index.groups
    const mode = plan === undefined ? undefined : coordinateMode(plan)
    for (const group of strip ? [index.groups[2]] : order) {
      if (group.id >= 3)
        q('#loading span').textContent = '读取数据 · ' + (group.id + 1) + ' / ' + index.groups.length
      try {
        await choose(client, index, { id: group.id, mode }, token, plan)
        if (current && notebook && !token.signal.aborted) openNotes(current, change, notebook)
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
declare const __EXAMPLE_SIZE__: number
if (!__EXAMPLE_SIZE__) {
  $('trySample').dataset.open = 'reference'
  $('vehicleDemo').remove()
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
    else if (button.dataset.open === 'strip') void open('strip')
    else picker(button.dataset.open === 'folder' ? 'directoryDialog' : 'fileDialog')
  }
for (const el of [input('fileDialog'), input('directoryDialog')])
  el.onchange = () => {
    const files = fromPicker(el)
    el.value = ''
    if (files.length) void open(files)
  }
$('unload').onclick = unload
$('saveProject').onclick = async () => {
  const ws = current
  if (!ws) return
  const token = beginLoading('核对数据')
  try {
    await saveProject(ws, token.signal, verification(token))
  } catch (err) {
    if (!aborted(err)) toast(message(err), 6000)
  } finally {
    if (loadToken === token) stopLoading()
  }
}
$('saveSimulation').onclick = () => {
  closeMenu()
  if (current) simulationDialog(current)
}
$('saveNative').onclick = () => saveNative('extract')
$('savePCD').onclick = () => saveNative('pcd')
$('saveScan').onclick = () => saveNative('scanCSV')
async function saveNative(format: 'extract' | 'pcd' | 'scanCSV') {
  const ws = current
  const cut = ws?.extraction
  if (!ws || (!cut && format !== 'extract')) return
  const suffix = { extract: '.npz', pcd: '.pcd', scanCSV: '-scan.csv' }[format]
  const label = cut
    ? '导出' + cut.label + { extract: '原值', pcd: ' PCD', scanCSV: '逐点 CSV' }[format]
    : '导出全部实测点'
  const token = beginLoading(label)
  try {
    if (!cut) {
      const file = await ws.client.call('originals', {}, token.signal)
      if (!token.signal.aborted) download(file, ws.baseName + '-all.ply')
      return
    }
    const { box } = cut
    const blob = await ws.client.call(
      format,
      { box, settings: ws.settings, scale: ws.ruler.scaleValues },
      token.signal,
      (n, total) => {
        if (token === loadToken)
          q('#loading span').textContent = label + ' · ' + Math.round((n * 100) / total) + '%'
      },
    )
    if (!token.signal.aborted) download(blob, ws.baseName + '-r' + box.top + '-c' + box.left + suffix)
  } catch (e) {
    if (!aborted(e)) toast(message(e))
  } finally {
    if (loadToken === token) stopLoading()
  }
}
$('batchOpen').onclick = () => {
  if (current && returnPath) return void resumeBatch(current, returnPath)
  if (current) openBatch(current, follow)
}
$('lineOpen').onclick = () => lineDialog(file => void open([{ path: file.name, file }]))
$('notesOpen').onclick = () => {
  if (current) openNotes(current, change)
}
$('savePlan').onclick = () => {
  if (current) savePlan(current)
}
$('loadPlan').onclick = () => {
  closeMenu()
  picker('planFile')
}
input('planFile').onchange = () => {
  const file = input('planFile').files?.[0]
  input('planFile').value = ''
  if (file) void open([{ file, path: file.name }])
}
$('cancel').onclick = stopLoading
$('toolsInfo').onclick = () => $('info').click()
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
  if (document.querySelector('dialog[open]')) return
  if (e.defaultPrevented) return
  if (e.key === 'Escape' && loadToken) {
    stopLoading()
    return
  }
  if (loadToken) return
  if (current && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.altKey && !e.shiftKey) {
    e.preventDefault()
    $('saveProject').click()
    return
  }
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
    e.target instanceof HTMLTextAreaElement ||
    e.target instanceof HTMLSelectElement
  )
    return
  const key = e.key.toLowerCase()
  if (key === 'i') {
    $('info').click()
    return
  }
  if (!current) return
  if (key === 'k') {
    e.preventDefault()
    $('tools').click()
  } else if (key === 'n') {
    e.preventDefault()
    $('notesOpen').click()
  } else if (key === 'a') {
    e.preventDefault()
    $('batchOpen').click()
  } else if (key === '[' || key === ']') {
    const id = current.ds.id + (key === '[' ? -1 : 1)
    if (current.index.groups[id]) void change({ id })
  } else if (current.key(key)) e.preventDefault()
})

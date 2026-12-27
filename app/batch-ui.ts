import { groupPicker } from './group-picker.ts'
import { check, message } from './model.ts'
import type { Workspace } from './workspace.ts'
import { $, input, btn, esc, all, icon, download, toast } from './ui.ts'
import { aborted, canceled, type Client } from './client.ts'
import { closeMenu, closeDrawer } from './shell.ts'
import { currentPlan } from './plan-ui.ts'
import { layout } from './source-layout.ts'
import { select } from './box-fields.ts'
import { hasGrilles, grilleSuite } from './grille-suite.ts'
import { simulationChecks } from './scenario.ts'
import {
  execute,
  product,
  checkOrder,
  recipeText,
  suiteOf,
  mergeTasks,
  titleOf,
  unpack,
  names,
  targetsFor,
  toJSON,
  jsonFile,
  type Suite,
  type Item,
  type Scope,
} from './suite.ts'
import { description, archive } from './batch-output.ts'
import { renderResults, type ResultState, type Follow } from './batch-results.ts'

declare const __STRIP_SUITE__: string
interface State {
  name: string
  tasks: Item[]
  scope: Scope
  selected: Set<number>
  result?: ResultState
  editing: boolean
  editingItem?: Item
}
const sessions = new WeakMap<Client, Map<string, State>>()
function session(ws: Workspace) {
  let map = sessions.get(ws.client)
  if (!map) sessions.set(ws.client, (map = new Map()))
  const key = JSON.stringify(layout(ws.ds))
  return { get: () => map.get(key), set: (state: State) => map.set(key, state) }
}
export function projectSuite(ws: Workspace) {
  const state = session(ws).get()
  if (state?.tasks.length) return suiteOf(state.name, state.tasks)
}
export function restoreSuite(ws: Workspace, suite: Suite) {
  session(ws).set(initial(ws, suite))
}
const taskOf = (ws: Workspace) => {
  const plan = currentPlan(ws)
  return { name: titleOf(plan), plan }
}
const template = (ws: Workspace) =>
  ws.ds.strip
    ? unpack(__STRIP_SUITE__, ws.ds)
    : ws.ds.recording?.simulated
      ? simulationChecks(ws.ds)
      : grilleSuite(ws.ds)!
function initial(ws: Workspace, suite?: Suite): State {
  const items = suite?.tasks.slice() ?? []
  if (!items.length && (ws.ds.strip || ws.ds.recording?.simulated)) suite = template(ws)
  if (!suite)
    try {
      items.push(taskOf(ws))
    } catch {}
  if (!items.length && !suite) suite = grilleSuite(ws.ds)
  return {
    name: suite?.name ?? '检测方案',
    tasks: suite?.tasks ?? items,
    scope: ws.index.groups.length > 1 && !hasGrilles(ws.ds) ? 'all' : 'current',
    selected: new Set([ws.ds.id]),
    editing: true,
  }
}
function taskList(state: State, follow: Follow, ws: Workspace, refresh: () => void) {
  const list = $('batchItems')
  const linked = state.tasks[1]?.from
  const output = (state.tasks.length === 1 || linked) && product(state.tasks[0].plan)
  $('batchNext').hidden = !output
  if (output) $('batchNext').textContent = '打开' + output
  $('batchNext').onclick = () => {
    state.editingItem = undefined
    follow(ws.args, undefined, undefined, undefined, state.tasks[0])
  }
  list.innerHTML = state.tasks
    .map(
      ({ name, plan, from }, i) => `<div class="batchItem">
    <input data-title="${i}" aria-label="检测项 ${i + 1} 名称" maxlength="64" value="${esc(name)}">
    <span><small>${from ? output + ' · ' : ''}${names[plan.action.kind]}</small>${esc(description(plan))}</span>
    <button data-view-task="${i}" class="icon" title="载入并运行此项" aria-label="运行第 ${i + 1} 项">${icon('eye')}</button>
    <button data-remove="${i}" class="icon" ${linked && !i ? 'disabled title="请先移除后续检测"' : 'title="移除"'} aria-label="移除第 ${i + 1} 项">${icon('close')}</button>
    </div>`,
    )
    .join('')
  for (const el of all<HTMLInputElement>('[data-title]', list))
    el.oninput = () => (state.tasks[Number(el.dataset.title)].name = el.value)
  for (const el of all('[data-remove]', list))
    el.onclick = () => {
      if (state.tasks[Number(el.dataset.remove)] === state.editingItem) state.editingItem = undefined
      state.tasks.splice(Number(el.dataset.remove), 1)
      refresh()
    }
  for (const el of all('[data-view-task]', list))
    el.onclick = () => {
      state.editingItem = state.tasks[Number(el.dataset.viewTask)]
      follow(
        ws.args,
        state.editingItem,
        undefined,
        undefined,
        state.editingItem.from ? state.tasks[0] : undefined,
      )
    }
  btn('batchSave').disabled = btn('batchRun').disabled = state.tasks.length === 0
  $('batchItems').hidden = !state.tasks.length
}
function scopes(ws: Workspace, state: State) {
  const many = ws.index.groups.length > 1
  const frames = ws.ds.frames > 1 && !ws.ds.streamLines
  const choices = {
    current: '当前数据',
    all: '全部数据组 · ' + ws.index.groups.length,
    selection: '指定数据组',
    frames: '当前组逐帧 · ' + (ws.ds.last - ws.ds.first + 1),
  }
  const scope = select('batchScope')
  scope.innerHTML = Object.entries(choices)
    .filter(([k]) => k === 'current' || (k === 'frames' ? frames : many))
    .map(([k, v]) => `<option value="${k}">${v}</option>`)
    .join('')
  if (state.scope === 'frames' && !frames) state.scope = 'current'
  scope.value = state.scope
  const groups = $('batchSelection')
  const draw = () => {
    groups.hidden = state.scope !== 'selection'
    if (!groups.hidden) groupPicker('batch', ws.index.groups, state.selected)
  }
  scope.onchange = () => {
    state.scope = scope.value as Scope
    draw()
  }
  draw()
}

export function openBatch(
  ws: Workspace,
  open: Follow,
  text?: string,
  back?: { generator: Item; item?: Item },
) {
  const dialog = $<HTMLDialogElement>('batchDialog')
  if (dialog.open) return
  closeMenu()
  closeDrawer()
  let state: State
  try {
    const saved = session(ws)
    state = text ? initial(ws, unpack(text, ws.ds)) : (saved.get() ?? initial(ws))
    if (ws.batchRegistration) {
      const plan = ws.batchRegistration
      if (state.editingItem?.plan.action.kind === 'register') state.editingItem.plan = plan
      else if (!state.tasks.some(t => JSON.stringify(t.plan) === JSON.stringify(plan)))
        state.tasks = mergeTasks(state.tasks, [{ plan, name: titleOf(plan) }])
      state.editingItem = undefined
      state.editing = true
    }
    saved.set(state)
  } catch (e) {
    toast(message(e))
    return
  }
  let token: AbortController | undefined
  dialog.innerHTML = `<div class="batchHead"><strong>批量检测</strong><button id="batchClose" class="icon" title="关闭 (Esc)" aria-label="关闭批量检测">${icon('close')}</button></div>
    <div id="batchMain"></div>
    <div id="batchError" role="alert" hidden></div>
    <div id="batchFoot"></div>`
  function close() {
    token?.abort()
    ws.signal.removeEventListener('abort', close)
    dialog.oncancel = null
    dialog.close()
    dialog.replaceChildren()
  }
  const follow: Follow = (...args) => {
    close()
    open(...args)
  }
  const cancel = () => {
    if (token) token.abort()
    else close()
  }
  dialog.oncancel = e => {
    e.preventDefault()
    cancel()
  }
  $('batchClose').onclick = cancel
  ws.signal.addEventListener('abort', close, { once: true })
  const error = (e: unknown) => {
    $('batchError').hidden = !e
    $('batchError').textContent = e ? message(e) : ''
  }
  const results = () => {
    state.editing = false
    error(null)
    renderResults(state.result!, follow, edit, pack)
  }
  function busy(title: string) {
    error(null)
    token = new AbortController()
    $('batchMain').innerHTML = `<div class="batchBusy"><span id="batchLabel">${esc(title)}</span>
      <progress max="1" value="0" id="batchProgress" aria-label="批量任务进度"></progress><small id="batchDone"></small></div>`
    $('batchFoot').innerHTML = '<span></span><button id="batchCancel">取消</button>'
    $('batchCancel').onclick = cancel
    const signal = token.signal
    const update = (v: number, label: string, info: string) => {
      if (signal.aborted) throw canceled()
      $<HTMLProgressElement>('batchProgress').value = v
      $('batchLabel').textContent = label
      $('batchDone').textContent = info
    }
    return { signal, update }
  }
  async function pack() {
    const { run, old } = state.result!
    const { signal, update } = busy('整理报告')
    let failure: unknown
    try {
      const zip = await archive(run, old, (d, t) => update(d / t, '整理报告', d + ' / ' + t))
      if (!signal.aborted) download(zip, run.suite.name + '-report.zip')
    } catch (e) {
      failure = e
    }
    token = undefined
    if (!ws.signal.aborted && dialog.open) {
      results()
      if (failure && !aborted(failure)) error(failure)
    }
  }
  const read = () => unpack(toJSON(suiteOf(state.name, state.tasks)), ws.ds)
  async function start() {
    try {
      const suite = read()
      const targets = targetsFor(ws.ds, ws.index, ws.args, state.scope, state.selected)
      const pictures = !!input('batchPictures')?.checked
      const { signal, update } = busy('开始检测')
      const run = await execute(
        suite,
        targets,
        (job, progress) => ws.client.call('batch', job, signal, progress),
        (i, n, t) =>
          update(
            (i + n / t) / targets.length,
            targets[i].name,
            i + 1 + ' / ' + targets.length + ' 组　·　' + Math.round((100 * n) / t) + '%',
          ),
        undefined,
        pictures,
      )
      if (signal.aborted) throw canceled()
      state.result = { run, page: 0, filter: 'all' }
      state.name = suite.name
      state.tasks = structuredClone(suite.tasks)
      state.editingItem = undefined
      results()
    } catch (e) {
      if (!ws.signal.aborted && dialog.open) {
        if (token) edit()
        if (!aborted(e)) error(e)
      }
    } finally {
      token = undefined
    }
  }
  function edit() {
    state.editing = true
    error(null)
    const hasCurrent = back ? !!back.item : ws.hasCurrentPlan
    $('batchMain').innerHTML = `<div class="batchScroll batchEditor">
      <div class="batchInputs"><label>方案名称<input id="batchName" maxlength="64" value="${esc(state.name)}"></label>
         <label>检测范围<select id="batchScope"></select></label></div>
      <div id="batchSelection" hidden></div>
      <div class="batchLine"><strong>检测项</strong><div class="batchActions">
        ${ws.ds.strip || ws.ds.recording?.simulated || hasGrilles(ws.ds) ? '<button id="batchExample">添加示例</button>' : ''}
        <button id="batchNext" hidden></button>
        <button id="batchAdd">${icon('folder')}添加方案</button>
        ${hasCurrent ? `<button id="batchCurrent">${icon('plus')}添加当前项</button><button id="batchReplace" hidden>更新此项</button>` : ''}
      </div></div>
      <input id="batchFiles" type="file" multiple hidden accept=".json">
      <div id="batchItems"></div>
    </div>`
    $('batchFoot').innerHTML =
      `<div class="batchActions">${state.result ? '<button id="batchLast">上次结果</button>' : ''}${ws.ds.kind === 'points' || ws.ds.kind === 'profile' ? '' : '<label class="pair"><input type="checkbox" id="batchPictures">报告附异常局部图</label>'}</div>
     <div class="batchActions"><button id="batchSave">保存组合方案</button><button id="batchRun" class="solid">运行检测</button></div>`
    const list = () => {
      error(null)
      taskList(state, follow, ws, list)
      const linked = !!state.tasks[1]?.from
      $('batchAdd').innerHTML = icon('folder') + (linked ? '添加后续方案' : '添加方案')
      if ($('batchReplace')) {
        const match =
          !back || JSON.stringify(back.generator.plan) === JSON.stringify(state.tasks[0]?.plan)
        $('batchCurrent').hidden = !match || (!!back ? state.tasks.length !== 1 && !linked : linked)
        $('batchReplace').hidden = !match || !state.editingItem || !!state.editingItem.from !== !!back
        $('batchReplace').title = '更新 ' + (state.editingItem?.name ?? '')
      }
      if ($('batchExample')) $('batchExample').hidden = state.tasks.length > 0
    }
    input('batchName').oninput = () => (state.name = input('batchName').value)
    scopes(ws, state)
    list()
    if ($('batchLast')) $('batchLast').onclick = results
    if ($('batchExample'))
      $('batchExample').onclick = () => {
        const { name, tasks } = template(ws)
        state.tasks = tasks
        state.name = name
        input('batchName').value = name
        list()
      }
    const add = (tasks: Item[]) => {
      state.tasks = mergeTasks(state.tasks, tasks)
      list()
    }
    if ($('batchCurrent'))
      $('batchCurrent').onclick = () => {
        try {
          add([back?.item ?? taskOf(ws)])
        } catch (e) {
          error(e)
        }
      }
    if ($('batchReplace'))
      $('batchReplace').onclick = () => {
        try {
          if (state.editingItem) {
            const plan = back?.item?.plan ?? currentPlan(ws)
            checkOrder(
              state.tasks.map(t => (t === state.editingItem ? { ...t, plan } : t)),
              !!state.tasks[1]?.from,
            )
            state.editingItem.plan = plan
          }
          state.editingItem = undefined
          list()
        } catch (e) {
          error(e)
        }
      }
    const files = input('batchFiles')
    $('batchAdd').onclick = () => files.click()
    files.onchange = async () => {
      const selected = Array.from(files.files ?? [])
      files.value = ''
      try {
        check(selected.length <= 32, '一次最多添加 32 个方案文件')
        const next: Item[] = []
        for (const file of selected) {
          const linked = !!state.tasks[1]?.from
          const suite = unpack(await recipeText(file), linked ? undefined : ws.ds)
          check(!linked || !suite.tasks[1]?.from, '请添加直接用于生成数据的方案')
          check(next.length + suite.tasks.length <= 32, '同一组合最多 32 项检测')
          next.push(...suite.tasks.map(t => (linked ? { ...t, from: 1 as const } : t)))
        }
        if (files.isConnected) add(next)
      } catch (e) {
        if (files.isConnected) error(e)
      }
    }
    $('batchSave').onclick = () => {
      try {
        const s = read()
        download(jsonFile(s), s.name + '.lsw.json')
      } catch (e) {
        error(e)
      }
    }
    $('batchRun').onclick = () => void start()
  }
  if (state.editing || !state.result) edit()
  else results()
  dialog.showModal()
}

import { $, btn, comma, download, icon } from './ui.ts'
import { message, type Methods } from './model.ts'
import { aborted, type Client } from './client.ts'
import { readPlan } from './plan.ts'
import { groupPicker } from './group-picker.ts'
import type { Workspace } from './workspace.ts'
import { jsonFile } from './suite.ts'
import { maxImages } from './texture.ts'

type Training = Methods['train']['result']
const learned = new WeakMap<Client, { selected: Set<number>; result?: Training }>()

export function trainDialog(ws: Workspace) {
  const dialog = $<HTMLDialogElement>('trainDialog')
  if (dialog.open) return
  const { client, index, signal } = ws
  const groups = index.groups.filter(g => g.annotation)
  let state = learned.get(client)
  if (!state) {
    state = { selected: new Set(groups.map(g => g.id)) }
    learned.set(client, state)
  }
  const memo = state
  const selected = memo.selected
  const controller = new AbortController()
  const close = () => {
    controller.abort()
    signal.removeEventListener('abort', close)
    dialog.oncancel = null
    dialog.close()
    dialog.replaceChildren()
  }
  signal.addEventListener('abort', close, { once: true })
  dialog.oncancel = e => {
    e.preventDefault()
    close()
  }
  dialog.innerHTML = `<div class="batchHead"><strong>训练像素模型</strong><button id="trainClose" class="icon" aria-label="关闭训练">${icon('close')}</button></div>
    <div class="batchScroll"><div id="trainBody" class="batchEditor"></div>
    <div id="trainError" role="alert" hidden></div></div>`
  $('trainClose').onclick = close
  const body = $('trainBody')
  function issue(e: unknown) {
    $('trainError').textContent = message(e)
    $('trainError').hidden = false
  }
  function ready(res: Training) {
    const { plan, log, duplicates } = res
    if (plan.action.kind !== 'surface') return
    const m = plan.action.spec.model!
    body.innerHTML = `<div class="batchLine"><strong>训练图 ${m.sources.length} 张 · 含前景 ${m.foregroundImages} 张</strong>
    <button id="trainPick">重新选择</button></div>
    <p>${comma(m.samples)} 个采样点 · ${m.trees.length} 棵树${duplicates ? ' · 去重 ' + duplicates + ' 张' : ''}</p>
    <div class="batchLine"><button id="trainLog">训练清单 CSV</button><div class="batchActions"><button id="trainApply">当前图试用</button>
      <button class="solid" id="trainSave">保存方案</button></div></div>`
    $('trainLog').onclick = () => download(log, 'training.csv')
    $('trainSave').onclick = () => download(jsonFile(plan), 'model.lsw.json')
    $('trainPick').onclick = pick
    $('trainApply').onclick = () => {
      try {
        const { action } = readPlan(JSON.stringify(plan), ws.ds)
        if (action.kind !== 'surface') return
        if (ws.mode !== 'image') ws.setMode('image')
        ws.surface.open(action.spec)
        close()
      } catch (e) {
        issue(e)
      }
    }
  }
  function pick() {
    $('trainError').hidden = true
    body.innerHTML = `<div id="trainSelection"></div>
      <p>按工件留出测试图。方案含训练文件指纹，批量评估会排除同一文件。</p>
      <div class="batchLine"><span id="trainCount"></span><button class="solid" id="trainGo">开始训练</button></div>`
    groupPicker('train', groups, selected, () => {
      const valid = selected.size >= 2 && selected.size <= maxImages
      btn('trainGo').disabled = !valid
      $('trainCount').textContent = valid
        ? '留出 ' + (groups.length - selected.size) + ' 张'
        : '选取 2 至 ' + maxImages + ' 张'
    })
    $('trainGo').onclick = async () => {
      $('trainError').hidden = true
      body.innerHTML = `<div class="batchBusy"><progress id="trainProgress" max="100" value="0" aria-label="训练进度"></progress><button id="trainStop">取消训练</button></div>`
      $('trainStop').onclick = close
      try {
        const result = await client.call('train', { ids: [...selected] }, controller.signal, n => {
          if (!controller.signal.aborted) $<HTMLProgressElement>('trainProgress').value = n
        })
        if (controller.signal.aborted) return
        memo.result = result
        ready(result)
      } catch (e) {
        if (controller.signal.aborted || aborted(e)) return
        pick()
        issue(e)
      }
    }
  }
  if (memo.result) ready(memo.result)
  else pick()
  dialog.showModal()
}

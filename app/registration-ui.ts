import { $, all, btn, comma, download, esc, icon, input, pressed } from './ui.ts'
import { numeric, options, select } from './box-fields.ts'
import type { Workspace } from './workspace.ts'
import { check, groupLabel, message, type Methods } from './model.ts'
import { aborted } from './client.ts'
import { makePlan, type Plan } from './plan.ts'
import { jsonFile } from './suite.ts'
import { checkedScale, type Scale } from './scale.ts'
import {
  canBeCloud,
  checkedRegister,
  maxPairs,
  poses,
  type Side,
  type RegisterSpec,
} from './point-pair.ts'
import { type Registration } from './registration.ts'
import { colorLimit, registrationCSV } from './registration-output.ts'
import { directions, registrationResults, pointAt } from './registration-results.ts'
import { previewTints, pairLayout, pairPane } from './registration-view.ts'
import { closeMenu, closeDrawer } from './shell.ts'

type Pair = Methods['pairPreview']['result']
type Picks = Record<Side, number[]>
const empty = (): Picks => ({ current: [], reference: [] })
export function registrationDialog(ws: Workspace, loaded?: Plan) {
  const dialog = $<HTMLDialogElement>('registerDialog')
  if (dialog.open || ws.ds.kind !== 'points') return
  closeMenu()
  closeDrawer()
  const initial = loaded?.action.kind === 'register' ? loaded.action.spec : undefined
  const names = ws.index.groups.filter(g => g.id !== ws.ds.id && canBeCloud(g)).map(groupLabel)
  const unitScale = (loaded?.scale ?? ws.ruler.scaleValues).xyz
  dialog.innerHTML = `<div class="batchHead"><strong>点云差异</strong><div id="regStatus"></div><button id="regClose" class="icon" aria-label="关闭点云差异">${icon('close')}</button></div>
 <div id="regSetup">
 <div class="regBar">
   <label>参考<select id="regTarget">${names.map((n, i) => `<option value="${i}">${esc(n)}</option>`).join('')}</select></label>
   <select aria-label="配准方式" id="regMethod">${options(poses)}</select>
   <label>距离限 ${numeric('regTolerance', '距离限', initial?.tolerance ?? null, 'min="0" placeholder="不限"')}<span id="regUnit"></span></label>
   <label id="regMinRow">覆盖率 ≥ ${numeric('regCoverage', '双向最低覆盖率', initial?.minCoverage ?? 99, 'min="0" max="100"')}%</label>
   <button class="icon" id="regTune" title="配准参数" aria-label="配准参数">${icon('tune')}</button>
   <button id="regRun" class="solid">开始对照</button>
 </div>
 <div class="regBar" id="regMore" hidden>
   <label>共用比例 ${numeric('regScale', '共用 XYZ 比例', unitScale, 'min="0" placeholder="原始单位"')} mm / 单位</label>
   <label id="regRefineRow"><input type="checkbox" id="regRefine" ${initial?.refine ? 'checked' : ''}>迭代精配准</label>
   <label id="regKeepRow">拟合保留率 ${numeric('regKeep', '拟合保留率', initial?.keep ?? 80, 'min="50" max="100"')}%</label>
 </div></div>
 <div class="regBar" id="regActions" hidden>
   <button id="regEdit">${icon('tune')}调整</button>
   <div class="regSwitch"><button data-direction="current">当前 → 参考</button><button data-direction="reference">参考 → 当前</button><button data-direction="overlay">叠加</button></div>
   <button id="regBatch">批量检测</button>
   <div class="regSave"><select id="regFormat" aria-label="导出内容"><option value="csv">明细 CSV</option><option id="regPLY" value="ply">差异 PLY</option><option value="plan">检测方案</option></select>
   <button id="regDownload" class="solid">导出</button></div>
 </div>
 <div id="regError" role="alert" hidden></div>
 <div id="regBusy" hidden><progress id="regProgress" max="100"></progress><button id="regCancel">取消</button></div>
 <div id="regViews" class="pairSplit"></div><div id="regFooter"></div>`
  const target = select('regTarget'),
    method = select('regMethod')
  if (initial) target.value = String(names.indexOf(initial.reference))
  method.value = initial?.method ?? 'same'
  let disposed = false
  let task: AbortController | undefined,
    screen = new AbortController(),
    pair: Pair | undefined
  let picks = empty(),
    plans: Plan | undefined
  const progress = $<HTMLProgressElement>('regProgress')
  const busy = (active: boolean) => {
    $('regBusy').hidden = !active
    if (active) progress.removeAttribute('value')
    for (const b of all<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>(
      '#regActions button,#regSetup button,#regSetup select,#regSetup input',
    ))
      b.disabled = active
  }
  const issue = (text = '') => {
    $('regError').textContent = text
    $('regError').hidden = !text
  }
  const onProgress = (n: number) => {
    progress.value = n
  }
  function close() {
    disposed = true
    task?.abort()
    screen.abort()
    ws.signal.removeEventListener('abort', close)
    dialog.oncancel = null
    dialog.close()
    dialog.replaceChildren()
  }
  $('regClose').onclick = close
  $('regCancel').onclick = () => {
    if (pair) task?.abort()
    else close()
  }
  ws.signal.addEventListener('abort', close, { once: true })
  dialog.oncancel = e => {
    e.preventDefault()
    if (task && pair) task.abort()
    else close()
  }
  async function work(fn: (signal: AbortSignal) => Promise<void>) {
    if (task) return
    task = new AbortController()
    issue()
    busy(true)
    try {
      await fn(task.signal)
    } catch (e) {
      if (!disposed && !aborted(e) && dialog.open) issue(message(e))
    } finally {
      task = undefined
      if (!disposed && dialog.open && $('regBusy')) {
        busy(false)
        btn('regRun').disabled = !pair
      }
    }
  }
  function reset() {
    screen.abort()
    screen = new AbortController()
    $('regViews').replaceChildren()
    $('regFooter').replaceChildren()
    $('regStatus').replaceChildren()
    issue()
  }

  let redraw = () => {}
  const manual = () => method.value === 'anchors'
  const refine = () => manual() && input('regRefine').checked
  function tune() {
    $('regKeepRow').hidden = method.value !== 'auto' && !refine()
    $('regRefineRow').hidden = !manual()
    $('regMinRow').hidden = !input('regTolerance').value
    $('regUnit').textContent = input('regScale').value ? 'mm' : '原始单位'
    pressed($('regTune'), !$('regMore').hidden)
  }
  $('regTune').onclick = () => {
    $('regMore').hidden = !$('regMore').hidden
    tune()
  }
  input('regScale').oninput = () => {
    input('regTolerance').value = ''
    tune()
  }
  input('regTolerance').oninput = tune
  input('regRefine').onchange = tune
  method.onchange = () => {
    issue()
    tune()
    redraw()
  }
  function edit(p: Pair) {
    reset()
    $('regSetup').hidden = false
    $('regActions').hidden = true
    $('regViews').classList.add('pairSplit')
    $('regViews').innerHTML =
      '<div id="regA" class="pairPane"></div><div id="regB" class="pairPane"></div>'
    $('regFooter').innerHTML =
      `<span id="regCounts"></span><div id="regAnchors"><span id="regPairs"></span>
    <button id="regUndoA">${icon('undo')}当前</button><button id="regUndoB">${icon('undo')}参考</button>
    <button id="regClear">清空</button></div>`
    const count = (side: Side) => {
      const a = p[side]
      return (a.count > a.ids.length ? comma(a.ids.length) + ' / ' : '') + comma(a.count)
    }
    const skipped = p.current.omitted + p.reference.omitted
    $('regCounts').textContent =
      '实测点 · ' +
      count('current') +
      ' 与 ' +
      count('reference') +
      (skipped ? ' · 已跳过 ' + comma(skipped) : '')
    const render = directions.map((side, i) => {
      const a = p[side],
        button = btn(i ? 'regUndoB' : 'regUndoA')
      const view = pairPane($(i ? 'regB' : 'regA'), screen.signal, i ? '参考点云' : '当前点云', j => {
        if (!manual() || task) return
        const list = picks[side]
        if (j < 0) {
          issue('未选中实测点')
          return
        }
        if (list.includes(j)) {
          issue('这个点已选取')
          return
        }
        if (list.length >= maxPairs) {
          issue('最多选取 ' + maxPairs + ' 对点')
          return
        }
        list.push(j)
        issue()
        redraw()
      })
      const map = pairLayout(ws, a.xyz)
      const { colors, normal } = previewTints(a.xyz)
      view.update((i ? '参考' : '当前') + ' · ' + a.name, map, colors, 0, false, normal)
      button.onclick = () => {
        if (!task) {
          picks[side].pop()
          issue()
          redraw()
        }
      }
      return () => {
        const list = picks[side]
        button.disabled = !list.length
        view.mark(
          manual() ? list.map((id, k) => ({ point: pointAt(a.xyz, id), label: String(k + 1) })) : [],
        )
      }
    })
    $('regClear').onclick = () => {
      if (!task) {
        picks = empty()
        issue()
        redraw()
      }
    }
    redraw = () => {
      $('regAnchors').hidden = !manual()
      const a = picks.current.length,
        b = picks.reference.length
      $('regPairs').textContent =
        a === b ? (a ? '已选 ' + a + ' 对' : '按相同顺序选取至少 3 对点') : '当前 ' + a + ' · 参考 ' + b
      render.forEach(f => f())
    }
    tune()
    redraw()
  }
  $('regEdit').onclick = () => {
    if (pair) edit(pair)
  }
  function job(p: Pair) {
    const element = input('regScale')
    check(!element.validity.badInput, '共用比例无效')
    const scale = checkedScale(element.value ? { xyz: element.valueAsNumber } : {})
    const value = input('regTolerance')
    check(!value.validity.badInput, '距离限无效')
    const q: RegisterSpec = {
      reference: p.reference.name,
      digest: p.reference.digest,
      method: method.value as RegisterSpec['method'],
      tolerance: value.value ? value.valueAsNumber : null,
      minCoverage: value.value ? input('regCoverage').valueAsNumber : 99,
    }
    if (manual()) {
      check(picks.current.length === picks.reference.length, '两边的对应点数量不同')
      q.anchors = picks.current.map((id, k) => [p.current.ids[id], p.reference.ids[picks.reference[k]]])
      q.sourceDigest = p.current.digest
      if (refine()) q.refine = true
    }
    if (refine() || method.value === 'auto') q.keep = input('regKeep').valueAsNumber
    return { scale, spec: checkedRegister(ws.ds, q) }
  }
  async function run(signal: AbortSignal) {
    if (!pair) return
    const request = job(pair)
    const r = await ws.client.call('register', request, signal, onProgress)
    if (signal.aborted) return
    const plan = makePlan(ws.ds, ws.ds.defaults, request.scale, { kind: 'register', spec: request.spec })
    show(r, request.scale, plan)
  }
  function show(r: Registration, scale: Scale, plan: Plan) {
    reset()
    plans = plan
    $('regSetup').hidden = true
    $('regActions').hidden = false
    $('regBatch').hidden = !!r.spec.anchors
    select('regFormat').value = 'csv'
    const side = registrationResults(ws, r, screen.signal)
    const name = ws.baseName + '-distance'
    $('regDownload').onclick = () => {
      if (select('regFormat').value === 'plan') download(jsonFile(plan), name + '.lsw.json')
      else if (select('regFormat').value === 'csv') download(registrationCSV(r), name + '.csv')
      else
        void work(async signal => {
          const direction = side()
          const file = await ws.client.call(
            'differenceFile',
            {
              scale,
              spec: r.spec,
              sourceDigest: r.sourceDigest,
              side: direction,
              transform: r.solution.transform,
              limit: colorLimit(r),
            },
            signal,
            onProgress,
          )
          if (!signal.aborted) download(file, name + '-' + direction + '.ply')
        })
    }
  }
  $('regBatch').onclick = () => {
    close()
    ws.batchRegistration = plans
    try {
      $('batchOpen').click()
    } finally {
      ws.batchRegistration = undefined
    }
  }
  $('regRun').onclick = () => void work(run)
  function load(replay = false) {
    pair = undefined
    picks = empty()
    reset()
    void work(async signal => {
      const name = names[target.selectedIndex]
      check(name, '找不到方案指定的参考点云')
      const p = await ws.client.call('pairPreview', { reference: name }, signal)
      if (signal.aborted) return
      pair = p
      if (replay && initial?.anchors) {
        const pairs = initial.anchors
        const list = (side: Side, j: number) => pairs.map(v => p[side].ids.indexOf(v[j]))
        if (p.current.digest === initial.sourceDigest && p.reference.digest === initial.digest) {
          const a = list('current', 0),
            b = list('reference', 1)
          if (!a.includes(-1) && !b.includes(-1)) picks = { current: a, reference: b }
        }
      }
      edit(p)
      if (replay && initial) {
        check(p.reference.digest === initial.digest, '参考点云已变化，请重新核实')
        check(!initial.anchors || picks.current.length, '原对应点不可用，请重新选择')
        await run(signal)
      }
    })
  }
  target.onchange = () => load()
  dialog.showModal()
  tune()
  load(!!initial)
}

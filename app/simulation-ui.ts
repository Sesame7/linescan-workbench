import type { Workspace } from './workspace.ts'
import { $, btn, comma, download, icon, input, modalTask } from './ui.ts'
import { check, message, type Bounds } from './model.ts'
import { layout } from './source-layout.ts'
import { numeric, options, select } from './box-fields.ts'
import {
  applicable,
  eventDefaults,
  eventNames,
  pixelEvent,
  sampleEvents,
  scenarioSchema,
  simulationChannels,
  simulationLimit,
  strengths,
  validateScenario,
  type Scenario,
  type Fault,
} from './scenario.ts'

export function simulationDialog(ws: Workspace) {
  const source = ws.extraction
  if (!source) return
  const { ds } = ws
  const dialog = $<HTMLDialogElement>('simulationDialog')
  const { signal, close } = modalTask(dialog, ws.signal)
  const kinds = Object.entries(eventNames).filter(([k]) => applicable(ds, k as Fault))
  const pair = (id: string, label: string, start: number, end: number) =>
    `<label>${label}<span class="sPair">${numeric(id + 'From', '起始' + label, start)}<span>–</span>${numeric(id + 'To', '终止' + label, end - 1)}</span></label>`
  const number = (id: string, label: string, n: number) =>
    `<label>${label}${numeric(id, label, n)}</label>`
  const box = source.box
  const pixels = (b: Bounds) => (b.right - b.left) * (b.bottom - b.top)
  const size = (b: Bounds) => comma(b.right - b.left) + ' × ' + comma(b.bottom - b.top)
  const limit = Math.floor(simulationLimit / simulationChannels(ds))
  const large = pixels(box) > limit || box.right - box.left > 32768 || box.bottom - box.top > 250000
  dialog.innerHTML = `<div class="drawerHead">
    <strong>模拟采集</strong>
    <button class="icon" id="simLoad" title="载入模拟参数" aria-label="载入模拟参数">${icon('folder')}</button>
    <button class="icon" id="simClose" aria-label="关闭">${icon('close')}</button>
    </div>
    <form class="rawOptions" novalidate>
    <input type="file" id="simFile" accept=".json" hidden>
    <details id="simArea" ${large ? 'open' : ''}>
    <summary id="simTitle"></summary>
    ${pair('simX', '列', box.left, box.right)}${pair('simY', '扫描行', box.top, box.bottom)}
    ${large ? '<button type="button" id="simCenter">取中段</button>' : ''}
    </details>
    <label>异常<select id="simKind">${options({ mixed: '综合测试', ...Object.fromEntries(kinds) })}</select></label>
    <div id="simOptions"></div>
    <details id="simDevice"><summary>模拟参数</summary>
    ${number('simPeriod', '采样周期 · µs', 5000)}
    ${number('simPulse', '每行脉冲', 10)}
    ${number('simSeed', '随机种子', 20240301)}
    </details>
    <output id="simStatus" hidden></output>
    <div class="pair"><button type="button" id="simOpen">打开副本</button><button id="simDownload" class="solid">导出 ZIP</button></div>
    </form>`
  const value = (id: string) => input(id).valueAsNumber
  const area = () => ({
    left: value('simXFrom'),
    right: value('simXTo') + 1,
    top: value('simYFrom'),
    bottom: value('simYTo') + 1,
  })
  const mode = select('simKind')
  let saved: Scenario | undefined
  const status = $('simStatus')
  const show = (msg = '', error = false) => {
    status.classList.toggle('error', error)
    status.textContent = msg
    status.hidden = !msg
  }
  const detail = () => {
    show()
    const b = area()
    const original =
      b.left === box.left && b.right === box.right && b.top === box.top && b.bottom === box.bottom
    $('simTitle').textContent = (original ? source.label : '取样范围') + ' · ' + size(b)
    const k = mode.value as Fault | 'mixed' | 'file'
    const locked = k === 'file'
    for (const el of Array.from(dialog.querySelectorAll<HTMLInputElement>('details input')))
      el.disabled = locked
    if (large) btn('simCenter').disabled = locked
    const body = $('simOptions')
    if (k === 'mixed' || k === 'file') {
      body.replaceChildren()
      if (locked && saved) show(saved.events.map(e => eventNames[e.kind]).join(' · '))
      return
    }
    const e = eventDefaults(ds, b, k, value('simPulse'), value('simPeriod'))
    body.innerHTML =
      (k === 'delay'
        ? number('simStart', '扫描行', e.start + b.top)
        : pair('simRow', '扫描行', e.start + b.top, e.end + b.top)) +
      (pixelEvent(k) ? pair('simCol', '列', e.left! + b.left, e.right! + b.left) : '') +
      (strengths[k] ? number('simAmount', strengths[k]!, e.amount!) : '')
  }
  function read(): Scenario {
    if (mode.value === 'file' && saved) return saved
    const b = area(),
      pulses = value('simPulse'),
      periodUs = value('simPeriod'),
      seed = value('simSeed')
    const kind = mode.value as Fault | 'mixed'
    const single = (k: Fault) => {
      const delay = k === 'delay'
      const start = value(delay ? 'simStart' : 'simRowFrom') - b.top
      return {
        kind: k,
        start,
        end: delay ? start + 1 : value('simRowTo') - b.top + 1,
        ...(pixelEvent(k) && {
          left: value('simColFrom') - b.left,
          right: value('simColTo') - b.left + 1,
        }),
        ...(strengths[k] && { amount: value('simAmount') }),
      }
    }
    return validateScenario(ds, {
      schema: scenarioSchema,
      input: layout(ds),
      settings: ws.settings,
      scale: ws.ruler.scaleValues,
      box: b,
      pulses,
      periodUs,
      seed,
      events: kind === 'mixed' ? sampleEvents(ds, b, pulses, periodUs) : [single(kind)],
    })
  }

  let busy = false
  function working(active: boolean) {
    busy = active
    for (const id of ['simOpen', 'simDownload', 'simLoad']) btn(id).disabled = active
    dialog.querySelector('form')!.inert = active
  }
  async function run(open: boolean) {
    if (busy || signal.aborted) return
    working(true)
    try {
      const job = read()
      show('0%')
      const zip = await ws.client.call('simulation', job, signal, (n, total) =>
        show(Math.round((n * 100) / total) + '%'),
      )
      if (signal.aborted) return
      const name = ws.baseName + '-simulation.zip'
      close()
      if (open) ws.openDerived?.(new File([zip], name, { type: zip.type }), '02-faults.lsw.jsonl')
      else download(zip, name)
    } catch (e) {
      if (!signal.aborted) show(message(e), true)
    } finally {
      if (!signal.aborted) working(false)
    }
  }
  const setArea = (b: Bounds) => {
    input('simXFrom').value = String(b.left)
    input('simXTo').value = String(b.right - 1)
    input('simYFrom').value = String(b.top)
    input('simYTo').value = String(b.bottom - 1)
  }
  $('simLoad').onclick = () => input('simFile').click()
  input('simFile').onchange = async () => {
    const file = input('simFile').files?.[0]
    input('simFile').value = ''
    if (!file || signal.aborted || busy) return
    working(true)
    try {
      check(file.size <= 65536, '模拟参数文件过大')
      const source = await file.text()
      if (signal.aborted) return
      saved = validateScenario(ds, JSON.parse(source))
      if (!mode.querySelector('[value=file]')) mode.add(new Option('文件参数', 'file'))
      mode.value = 'file'
      mode.dispatchEvent(new Event('change'))
    } catch (e) {
      if (!signal.aborted) show(e instanceof SyntaxError ? '无法解析模拟参数' : message(e), true)
    } finally {
      if (!signal.aborted) working(false)
    }
  }
  if (large)
    $('simCenter').onclick = () => {
      const w = Math.min(32768, box.right - box.left)
      const h = Math.min(250000, box.bottom - box.top, Math.floor(limit / w))
      const left = Math.floor((box.left + box.right - w) / 2),
        top = Math.floor((box.top + box.bottom - h) / 2)
      setArea({ left, right: left + w, top, bottom: top + h })
      detail()
    }
  $('simArea').onchange = detail
  mode.onchange = () => {
    if (mode.value === 'file' && saved) {
      setArea(saved.box)
      input('simPulse').value = String(saved.pulses)
      input('simPeriod').value = String(saved.periodUs)
      input('simSeed').value = String(saved.seed)
    }
    detail()
  }
  $('simClose').onclick = close
  $('simOpen').onclick = () => void run(true)
  dialog.querySelector('form')!.onsubmit = e => {
    e.preventDefault()
    void run(false)
  }
  if (box.bottom - box.top < 40) mode.value = 'drop'
  detail()
  if (large) show('范围过大，请缩小范围或取中段', true)
  dialog.showModal()
}

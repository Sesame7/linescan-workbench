import type { Workspace } from './workspace.ts'
import { english } from './locale.ts'
import { recordAt } from './model.ts'
import { closeMenu } from './shell.ts'
import { $, input, toast } from './ui.ts'

const coordinate = (id: string, label: string, min: number, max: number, value: number) =>
  `<input id="${id}" aria-label="${label}" type="number" inputmode="${min < 0 ? 'decimal' : 'numeric'}" required step="1" min="${min}" max="${max}" value="${value}">`

function numberAt(id: string) {
  const field = input(id)
  if (field.validity.valid && Number.isSafeInteger(field.valueAsNumber)) return field.valueAsNumber
  field.select()
  toast(
    field.getAttribute('aria-label')! + (english ? ' ' : '') + '范围为 ' + field.min + ' – ' + field.max,
  )
}

function pointMenu(ws: Workspace) {
  const scene = ws.scene!,
    page = ws.ds.pointPage
  const n = page?.total ?? ws.ds.pointRecords ?? ws.ds.totalPoints!
  const measure = ws.ruler.active && scene.loaded && !scene.presentation
  $('locate').innerHTML =
    `<label class="pair">点号${coordinate('goPoint', '点号', 0, n - 1, scene.pinned?.id ?? page?.first ?? 0)}</label>
     ${measure ? '<div class="pair"><button id="go">定位</button><button class="solid" id="takePoint">取点</button></div>' : '<button class="solid" id="go">定位</button>'}`
  const locate = (pick = false) => {
    const id = numberAt('goPoint')
    if (id === undefined) return
    const outside = page && (id < page.first || id >= page.first + page.count)
    if (pick && outside) {
      toast('取点限当前分段')
      return
    }
    closeMenu()
    if (!outside) return void scene.lookup(id, pick)
    const target = ws.index.groups.find(g => {
      const p = g.pointPage
      return p && p.file === page.file && id >= p.first && id < p.first + p.count
    })
    if (target) ws.choose({ id: target.id, locatePoint: id })
    else toast('找不到对应的实测点')
  }
  $('go').onclick = () => locate()
  if (measure) $('takePoint').onclick = () => locate(true)
  return () => locate(measure)
}

function gridMenu(ws: Workspace) {
  const grid = ws.grid!,
    { ds } = ws
  const frames = !ds.streamLines && ds.frames > 1 && ds.solo == null
  const lag = frames && grid.jumpChannel === 'height' ? ws.settings.offset : 0
  const { view, overlays } = grid
  const current = overlays.cursor?.line ?? overlays.line ?? Math.floor(view.line)
  const col = overlays.cursor?.col ?? Math.floor(view.col)
  const source = recordAt(ds, current, lag)
  const frame = lag ? '高度帧' : '原始帧'
  const line = coordinate('goLine', '扫描行号', 0, view.lines - 1, current)
  const rows = frames
    ? `<div class="pair"><select id="goBasis" aria-label="定位方式"><option value="frame">${frame}</option><option value="line">扫描行号</option></select>
       ${coordinate('goFrame', frame, recordAt(ds, 0, lag).frame, recordAt(ds, view.lines - 1, lag).frame, source.frame)}${line}</div>
       <label id="goInFrame" class="pair">帧内行${coordinate('goRow', '帧内行', 0, ds.rows - 1, source.row)}</label>`
    : `<label class="pair">行号${coordinate('goRow', '行号', 0, view.lines - 1, current)}</label>`
  $('locate').innerHTML =
    rows +
    `<label class="pair">列号${coordinate('goColumn', '列号', 0, ds.cols - 1, col)}</label>
     <button class="solid" id="go">定位</button>`
  const sourceLine = () =>
    (input('goFrame').valueAsNumber - ds.first) * ds.rows + input('goRow').valueAsNumber - lag
  if (frames) {
    $('goLine').hidden = true
    $('goBasis').onchange = () => {
      const absolute = $<HTMLSelectElement>('goBasis').value === 'line'
      if (absolute) {
        const value = sourceLine()
        input('goLine').value =
          input('goFrame').validity.valid &&
          input('goRow').validity.valid &&
          value >= 0 &&
          value < view.lines
            ? String(value)
            : ''
      } else {
        const field = input('goLine')
        const at = field.validity.valid ? recordAt(ds, field.valueAsNumber, lag) : undefined
        input('goFrame').value = String(at?.frame ?? '')
        input('goRow').value = String(at?.row ?? '')
      }
      $('goFrame').hidden = $('goInFrame').hidden = absolute
      $('goLine').hidden = !absolute
      input(absolute ? 'goLine' : 'goFrame').select()
    }
  }
  const locate = () => {
    let at: number | undefined
    if (frames && $('goLine').hidden) {
      if (numberAt('goFrame') === undefined || numberAt('goRow') === undefined) return
      at = sourceLine()
      if (at < 0 || at >= view.lines) {
        input('goRow').select()
        toast('所选行不在当前配对范围内')
        return
      }
    } else at = numberAt(frames ? 'goLine' : 'goRow')
    if (at === undefined) return
    const column = numberAt('goColumn')
    if (column === undefined) return
    closeMenu()
    grid.go(at, column)
  }
  $('go').onclick = locate
  return locate
}

export function jumpMenu(ws: Workspace) {
  const locate = ws.ds.kind === 'points' ? pointMenu(ws) : gridMenu(ws)
  $('locate').onkeydown = e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.isComposing) locate()
  }
}

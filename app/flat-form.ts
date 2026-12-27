import { check, groupLabel, lineCount, type Bounds } from './model.ts'
import { $, btn, input, esc } from './ui.ts'
import { bindBox, boxFields, numeric, field, select } from './box-fields.ts'
import { flatLimit, readFlat, type Exposure, type FlatJob } from './flat-field.ts'
import type { Workspace } from './workspace.ts'

export function flatForm(
  ws: Workspace,
  job: FlatJob,
  run: (q: FlatJob) => void,
  fail: (s: string) => void,
  reset: (box: Bounds) => void,
) {
  const { ds, index, grid } = ws
  const s = job.spec
  const body = $('syncBody')
  const groups = index.groups.filter(g => g.kind !== 'points' && g.kind !== 'profile')
  const choices = groups
    .map(
      g =>
        `<option value="${g.id}">${esc(g.displayName ?? groupLabel(g))}${g.id === ds.id ? ' · 当前' : ''}</option>`,
    )
    .join('')
  const group = (k: string, label: string, hint: string) =>
    field(label, `<select id="flat${k}"><option value="">${hint}</option>${choices}</select>`)
  const pair = (k: string, label: string, q?: Exposure) =>
    `<div id="flat${k}Lines">${field(label, `<span class="sPair">${numeric('flat' + k + 'From', label + '起始行', q?.start ?? 0, 'min="0"')}<span>–</span>${numeric('flat' + k + 'To', label + '结束行', q?.end === undefined ? null : q.end - 1, 'min="0" placeholder="自动"')}</span>`)}</div>`
  body.innerHTML = `<form id="syncForm" novalidate>
    <div class="sBlock">
      ${
        job.file
          ? `<div class="dCoverage">已载入 ${ds.cols} 列系数<button type="button" id="flatClear">重新标定</button></div>`
          : `${group('Light', '白场', '选择均匀亮场')}${group('Dark', '暗场', '黑位为 0')}
       <details id="flatBand"><summary>采样行与参数</summary><div class="sBlock">
       ${pair('Light', '白场行', s?.light)}${pair('Dark', '暗场行', s?.dark)}
       <div class="sChecks"><label>饱和值${numeric('flatSat', '饱和值', s?.saturation, 'min="0" placeholder="' + (ds.imageWhite ?? '未指定') + '"')}</label>
       <label>最低响应 · %${numeric('flatMin', '最低响应百分比', s?.minimum ?? 20, 'min="1" max="100"')}</label></div></div></details>`
      }
    </div>
    <div class="sBlock">${boxFields(ds, job.box)}</div>
    <p id="flatError" class="dWarning" role="alert" hidden></p>
    <input type="file" id="flatFile" accept=".json" hidden>
    <div class="sButtons"><button type="button" id="flatLoad">载入系数</button><button class="solid" id="flatRun">预览校正</button></div>
    </form>`
  body.scrollTop = 0
  const box = bindBox(
    ds,
    () => grid!.view.area,
    b => {
      grid!.overlays.box = b
      grid!.refresh()
    },
  )
  const read = (): FlatJob => {
    const area = box.read()
    if (job.file) return { box: area, file: job.file }
    const exposure = (k: string): Exposure => {
      const id = select('flat' + k).value
      check(id !== '', '请选择白场数据')
      const last = input('flat' + k + 'To')
      check(!last.validity.badInput, '参考行范围无效')
      return {
        id: Number(id),
        start: input('flat' + k + 'From').valueAsNumber,
        end: last.value === '' ? undefined : last.valueAsNumber + 1,
      }
    }
    const max = input('flatSat')
    check(!max.validity.badInput, '饱和值无效')
    return {
      box: area,
      spec: {
        light: exposure('Light'),
        dark: select('flatDark').value ? exposure('Dark') : undefined,
        minimum: input('flatMin').valueAsNumber,
        saturation: max.value ? max.valueAsNumber : null,
      },
    }
  }
  if (job.file)
    $('flatClear').onclick = () => {
      try {
        reset(box.read())
      } catch (error) {
        fail((error as Error).message)
      }
    }
  else {
    const white = select('flatLight'),
      dark = select('flatDark')
    const guess = (re: RegExp) => groups.find(g => g.id !== ds.id && re.test(groupLabel(g)))?.id
    white.value = String(
      s?.light.id ?? guess(/^(?:white|light|bright|flat|白场|亮场)(?:[ ._-]|$)/i) ?? '',
    )
    dark.value = String((s ? s.dark?.id : guess(/^(?:dark|black|暗场|黑场)(?:[ ._-]|$)/i)) ?? '')
    const adjust = () => {
      $('flatDarkLines').hidden = !dark.value
      if ([white.value, dark.value].includes(String(ds.id)))
        $<HTMLDetailsElement>('flatBand').open = true
    }
    white.onchange = dark.onchange = adjust
    adjust()
  }
  $('syncForm').onsubmit = e => {
    e.preventDefault()
    try {
      run(read())
    } catch (error) {
      fail((error as Error).message)
    }
  }
  const file = input('flatFile')
  $('flatLoad').onclick = () => file.click()
  file.onchange = async () => {
    const item = file.files?.[0]
    file.value = ''
    if (!item) return
    const accept = btn('flatRun')
    accept.disabled = true
    try {
      check(item.size <= 16 * 1024 * 1024, '平场文件过大')
      const calibration = readFlat(await item.text(), ds)
      if (file.isConnected) run({ box: box.read(), file: calibration })
    } catch (error) {
      if (file.isConnected) fail((error as Error).message)
    } finally {
      accept.disabled = false
    }
  }
  return box
}

export function flatArea(ws: Workspace, box?: Bounds) {
  if (box) return box
  const ds = ws.ds
  const max = ds.defaults.height ? 4_000_000 : flatLimit
  const h = Math.min(Math.floor(max / ds.cols), lineCount(ds), 1_000_000)
  const top = Math.max(0, Math.min(lineCount(ds) - h, Math.floor(ws.grid!.view.line - h / 2)))
  return { left: 0, right: ds.cols, top, bottom: top + h }
}

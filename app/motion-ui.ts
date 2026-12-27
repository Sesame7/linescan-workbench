import { $, input, comma, download, fmt } from './ui.ts'
import { numeric, select, field } from './box-fields.ts'
import type { Timing } from './timing.ts'
import type { Sampling } from './motion.ts'
import type { Scale } from './scale.ts'
import type { Workspace } from './workspace.ts'

const mm = (n: number) => fmt(n, 6)
const stats = (items: [string, number][]) =>
  `<div class="sStats">${items.map(([label, n]) => `<div>${label}<b>${comma(n)}</b></div>`).join('')}</div>`
export function showSampling(
  ws: Workspace,
  r: Timing,
  create: (q: Sampling, scale?: Scale) => void,
  edit: () => void,
  retry?: Sampling,
  scale: Scale = ws.ruler.scaleValues,
) {
  const path = r.travel
  const host = $('tSampling')
  if (!path || typeof path === 'string' || ws.ds.cut) return
  const q = retry ?? r.spec.sampling
  const uniform = q?.kind ? undefined : q
  const pitch = uniform?.pitch ?? Number((r.pitch ?? path.min).toPrecision(12))
  const limit = uniform?.tolerance ?? pitch / 2
  const result = r.sampled,
    scan = r.measured
  const file = scan?.ply ?? result?.npz
  if (file && (result || scan)) {
    const title = scan ? '实测点云 · mm' : '等距图 · ' + mm(pitch) + ' mm/行'
    const summary = scan
      ? stats([
          ['有效点', scan.points],
          ['扫描行', scan.rows],
          ['空行', scan.empty],
        ])
      : stats([
          ['行数', result!.rows],
          ['重复', result!.repeated],
          ['留空', result!.missed],
        ]) + `<span>最大取样偏差 ${mm(result!.maxError)} mm</span>`
    host.innerHTML = `<div class="sActions"><b>${title}</b><button id="tAdjust">调整${scan ? '输出' : '取样'}</button></div>
      ${summary}
      <div class="sButtons"><button id="tDownload">下载 ${scan ? 'PLY' : 'NPZ'}</button><button class="solid" id="tOpen">保存并打开</button></div>`
    $('tAdjust').onclick = edit
    const save = (open: boolean) => {
      const name = ws.baseName + (scan ? '-encoder.ply' : '-equidistant.npz')
      download(file, name)
      if (open) ws.openDerived?.(new File([file], name))
    }
    $('tDownload').onclick = () => save(false)
    $('tOpen').onclick = () => save(true)
    return
  }
  const depth = !!ws.ds.defaults.height
  const xKey = ws.ds.axis || ws.ds.paired ? 'x' : 'column'
  host.innerHTML = `<details id="tSample" ${q ? 'open' : ''}><summary>${depth ? '按行程重建' : '按行程等距取样'}</summary>
    <div class="sBlock">
    <span>行程 ${mm(path.span)} mm · 步距 ${mm(path.min)}${path.min === path.max ? '' : ' – ' + mm(path.max)} mm</span>
    ${depth ? field('输出', '<select id="tMode"><option value="npz">等距图 · NPZ</option><option value="ply">实测点云 · PLY</option></select>') : ''}
    ${field('范围', `<select id="tArea">${q?.box ? '<option value="saved">指定选区</option>' : ''}<option value="all">全部</option><option value="view">当前视区</option></select>`)}
    <div class="sChecks" id="tUniform">
      <label>目标行距（mm）${numeric('tPitch', '目标行距', pitch, 'min="0"')}</label>
      <label>最大偏差（mm）${numeric('tLimit', '最大取样偏差', limit, 'min="0"')}</label>
    </div>
    ${
      depth
        ? `<div class="sChecks" id="tBasis" hidden>
      <label>${xKey === 'x' ? 'X · mm/单位' : '列距（mm）'}${numeric('tX', '横向标定', scale[xKey], 'min="0"')}</label>
      <label>${ws.ds.paired ? 'R' : 'Z'} · mm/单位${numeric('tZ', '高度标定', scale.z, 'min="0"')}</label>
    </div>`
        : ''
    }
    <p class="danger" id="tSampleError" hidden></p>
    <button class="solid" id="tCreate">生成等距图</button></div></details>`
  const measured = () => depth && select('tMode').value === 'ply'
  if (depth) {
    const mode = select('tMode')
    const change = () => {
      $('tUniform').hidden = measured()
      $('tBasis').hidden = !measured()
      $('tCreate').textContent = measured() ? '生成实测点云' : '生成等距图'
      $('tSampleError').hidden = true
    }
    mode.value = q?.kind ?? 'npz'
    mode.onchange = change
    change()
  }
  $('tCreate').onclick = () => {
    const area = select('tArea').value
    const box = area === 'saved' ? q?.box : area === 'view' ? ws.grid!.view.area : undefined
    if (measured()) {
      const x = input('tX').valueAsNumber,
        z = input('tZ').valueAsNumber
      if (![x, z].every(v => v > 0 && v <= 1e9)) {
        $('tSampleError').textContent = '请填写有效的横向与高度标定'
        $('tSampleError').hidden = false
        return
      }
      return create({ kind: 'ply', box }, { ...ws.ruler.scaleValues, [xKey]: x, z })
    }
    create({
      pitch: input('tPitch').valueAsNumber,
      tolerance: input('tLimit').valueAsNumber,
      ...(box && { box }),
    })
  }
}

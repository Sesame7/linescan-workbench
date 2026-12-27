import { $, input, comma, download, fmt } from './ui.ts'
import { numeric, select, field } from './box-fields.ts'
import type { Timing } from './timing.ts'
import type { Sampling } from './motion.ts'
import type { Workspace } from './workspace.ts'

const mm = (n: number) => fmt(n, 6)

export function showSampling(
  ws: Workspace,
  r: Timing,
  create: (q: Sampling) => void,
  edit: () => void,
  retry?: Sampling,
) {
  const path = r.travel
  const host = $('tSampling')
  if (!path || typeof path === 'string' || ws.ds.cut) return
  const q = retry ?? r.spec.sampling
  const pitch = q?.pitch ?? Number((r.pitch ?? path.min).toPrecision(12))
  const limit = q?.tolerance ?? pitch / 2
  const result = r.sampled
  if (result?.npz) {
    const { npz, rows, missed, repeated, maxError } = result
    host.innerHTML = `<div class="sActions"><b>等距图 · ${mm(pitch)} mm/行</b><button id="tAdjust">调整取样</button></div>
      <div class="sStats"><div>行数<b>${comma(rows)}</b></div><div>重复<b>${comma(repeated)}</b></div><div>留空<b>${comma(missed)}</b></div></div>
      <span>最大取样偏差 ${mm(maxError)} mm</span>
      <div class="sButtons"><button id="tDownload">下载 NPZ</button><button class="solid" id="tOpen">保存并打开</button></div>`
    $('tAdjust').onclick = edit
    const save = (open: boolean) => {
      const name = ws.baseName + '-equidistant.npz'
      download(npz, name)
      if (open) ws.openDerived?.(new File([npz], name))
    }
    $('tDownload').onclick = () => save(false)
    $('tOpen').onclick = () => save(true)
    return
  }
  host.innerHTML = `<details id="tSample" ${q ? 'open' : ''}><summary>按行程等距取样</summary>
    <div class="sBlock">
    <span>行程 ${mm(path.span)} mm · 步距 ${mm(path.min)}${path.min === path.max ? '' : ' – ' + mm(path.max)} mm</span>
    ${field('范围', `<select id="tArea">${q?.box ? '<option value="saved">指定选区</option>' : ''}<option value="all">全部</option><option value="view">当前视区</option></select>`)}
    <div class="sChecks">
      <label>目标行距（mm）${numeric('tPitch', '目标行距', pitch, 'min="0"')}</label>
      <label>最大偏差（mm）${numeric('tLimit', '最大取样偏差', limit, 'min="0"')}</label>
    </div>
    <p class="danger" id="tSampleError" hidden></p>
    <button class="solid" id="tCreate">生成等距图</button></div></details>`
  $('tCreate').onclick = () => {
    const area = select('tArea').value
    const box = area === 'saved' ? q?.box : area === 'view' ? ws.grid!.view.area : undefined
    create({
      pitch: input('tPitch').valueAsNumber,
      tolerance: input('tLimit').valueAsNumber,
      ...(box && { box }),
    })
  }
}

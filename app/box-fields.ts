import { lineCount, type Bounds, type Dataset } from './model.ts'
import { $, input, comma } from './ui.ts'
import { areaSize } from './window.ts'
export const select = (id: string) => $<HTMLSelectElement>(id)
export const numeric = (id: string, label: string, value?: number | null, extra = '') =>
  `<input type="number" id="${id}" aria-label="${label}" step="any" value="${value ?? ''}" ${extra}>`
export const field = (label: string, html: string) =>
  `<label class="sGroup"><span>${label}</span>${html}</label>`
export const options = (map: Record<string, string>) =>
  Object.entries(map)
    .map(([v, label]) => `<option value="${v}">${label}</option>`)
    .join('')
export function boxFields(ds: Dataset, box: Bounds, along = false) {
  const pair = (text: string, first: string, last: string, a: number, b: number, max: number) =>
    `<div class="sGroup"><span>${text}</span><div class="sPair">${numeric('roi' + first, '起始' + text, a, 'min="0" max="' + (max - 1) + '"')}<span>–</span>${numeric('roi' + last, '终止' + text, b - 1, 'min="0" max="' + (max - 1) + '"')}</div></div>`
  return `${pair('列', 'Left', 'Right', box.left, box.right, ds.cols)}${pair('扫描行', 'Top', 'Bottom', box.top, box.bottom, lineCount(ds))}
  <div class="sRange"><span id="roiArea"></span><button id="roiView" type="button">可见</button>${along ? '<button id="roiAlong" type="button" title="保留选中的列，沿扫描方向取全长">全长</button>' : ''}<button id="roiAll" type="button">全部</button></div>`
}
export function bindBox(ds: Dataset, visible: () => Bounds, change: (b: Bounds) => void) {
  const keys = ['Left', 'Top', 'Right', 'Bottom']
  const read = () => ({
    left: input('roiLeft').valueAsNumber,
    right: input('roiRight').valueAsNumber + 1,
    top: input('roiTop').valueAsNumber,
    bottom: input('roiBottom').valueAsNumber + 1,
  })
  const update = () => {
    const b = read()
    const ok =
      Object.values(b).every(Number.isSafeInteger) &&
      b.left >= 0 &&
      b.right <= ds.cols &&
      b.left < b.right &&
      b.top >= 0 &&
      b.top < b.bottom &&
      b.bottom <= lineCount(ds)
    $('roiArea').textContent = ok ? comma(areaSize(b)) + ' px' : '范围无效'
    if (ok) change(b)
  }
  const set = (b: Bounds) => {
    const v = [b.left, b.top, b.right - 1, b.bottom - 1]
    keys.forEach((k, i) => (input('roi' + k).value = String(v[i])))
    update()
  }
  for (const k of keys) input('roi' + k).oninput = update
  $('roiAll').onclick = () => set({ left: 0, top: 0, right: ds.cols, bottom: lineCount(ds) })
  const along = $('roiAlong')
  if (along) along.onclick = () => set({ ...read(), top: 0, bottom: lineCount(ds) })
  $('roiView').onclick = () => set(visible())
  update()
  return { set, read }
}

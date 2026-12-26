import type { GridView } from './grid.ts'
import { $, input } from './ui.ts'
import { select } from './box-fields.ts'
export function mixForm(prefix: string) {
  return `<div class="mixForm">
   <label class="form-row">对照方式<select id="${prefix}Mix"><option value="split">并排</option><option value="blend">叠加</option><option value="wipe">卷帘</option></select></label>
   <label class="form-row" id="${prefix}MixLevel" hidden><span></span><input id="${prefix}Ratio" min="0" max="100" type="range"><output></output></label>
  </div>`
}
export function bindMix(grid: GridView, prefix: string) {
  const kind = select(prefix + 'Mix'),
    level = input(prefix + 'Ratio'),
    row = $(prefix + 'MixLevel')
  kind.value = grid.mix
  level.value = String(Math.round(grid.amount * 100))
  function adjust() {
    const mode = kind.value as GridView['mix']
    grid.composite(mode, level.valueAsNumber / 100)
    row.hidden = mode === 'split'
    row.querySelector('span')!.textContent = mode === 'blend' ? '不透明度' : '分界位置'
    row.querySelector('output')!.textContent = level.value + '%'
  }
  level.oninput = kind.onchange = adjust
  adjust()
}

export function setControls(grid: GridView) {
  for (const prefix of ['display', 'sync']) {
    if (!$(prefix + 'Mix')) continue
    select(prefix + 'Mix').value = grid.mix
    const n = Math.round(grid.amount * 100)
    input(prefix + 'Ratio').value = String(n)
    $(prefix + 'MixLevel').hidden = grid.mix === 'split'
    $(prefix + 'MixLevel').querySelector('output')!.textContent = n + '%'
  }
}
export function bindWipe(grid: GridView, signal: AbortSignal) {
  const bar = $('wipe')
  const slide = (v: number) => {
    grid.composite('wipe', v)
    setControls(grid)
  }
  bar.addEventListener(
    'pointerdown',
    e => {
      if (e.button === 0) bar.setPointerCapture(e.pointerId)
    },
    { signal },
  )
  bar.addEventListener(
    'pointermove',
    e => {
      if (!bar.hasPointerCapture(e.pointerId)) return
      const rect = $('panels').getBoundingClientRect()
      slide((e.clientX - rect.left) / rect.width)
    },
    { signal },
  )
  bar.addEventListener(
    'keydown',
    e => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      slide(
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? 1
            : grid.amount + (e.key === 'ArrowLeft' ? -0.01 : 0.01),
      )
      e.preventDefault()
      e.stopPropagation()
    },
    { signal },
  )
}

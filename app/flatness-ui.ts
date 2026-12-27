import { $, btn, fmt, icon, input } from './ui.ts'
import { message, type Dataset } from './model.ts'
import { numeric } from './box-fields.ts'
import { lineTitle } from './tiles.ts'
import { closeDrawer } from './shell.ts'
import { statusText } from './suite.ts'
import { zoneWarning, type Assessment, type FlatnessRule } from './flatness.ts'
import type { Result } from './dimensions.ts'

export function planeStatus(result: Result) {
  const grade = result.assessment
  if (!grade) return ''
  const z = result.plane?.slab
  return statusText[grade.status] + (z?.resolved ? ' · ' + fmt(z.width, 4) + ' mm' : '')
}

function criteria(rule?: Assessment) {
  const field = (id: string, label: string, value?: number) =>
    `<label class="form-row">${label}${numeric(id, label, value)}</label>`
  return `<details id="flatRule" ${rule ? 'open' : ''}><summary>平面度判定${rule ? ' · ' + statusText[rule.status] : ''}</summary>
  <form id="flatForm">
    ${field('zoneLimit', '上限（mm）', rule?.limit)}
    ${field('zoneMin', '最低有效率（%）', rule?.minValid ?? 100)}
    <p class="danger" id="zoneError" hidden></p>
    <div class="sButtons">
      ${rule ? '<button type="button" id="zoneClear">清除</button>' : ''}
      <button type="button" id="zoneSave">保存方案</button>
      <button class="solid">应用</button>
    </div>
  </form></details>`
}
export function planeDetails(ds: Dataset, r: Result, editable: boolean) {
  const z = r.plane?.slab,
    g = r.assessment
  const contacts = z && z.low !== z.high ? z.contacts : undefined
  const links =
    contacts
      ?.map(
        (p, i) =>
          `<button class="rowButton" id="slabContact${i}">${i ? '高侧' : '低侧'} · ${lineTitle(ds, p.line, 0)} · 列 ${p.col}${icon('next')}</button>`,
      )
      .join('') ?? ''
  const note = r.plane ? zoneWarning(r.plane) : ''
  const form = editable && (z || g) ? criteria(g) : ''
  return {
    note,
    links,
    form,
    bind: (go: (line: number, col: number) => void, apply: (rule?: FlatnessRule) => void) => {
      contacts?.forEach((p, i) => {
        $('slabContact' + i).onclick = () => {
          closeDrawer()
          go(p.line, p.col)
        }
      })
      if (!form) return
      const submit = (save: boolean) => {
        try {
          const rule = {
            limit: input('zoneLimit').valueAsNumber,
            minValid: input('zoneMin').valueAsNumber,
          }
          apply(rule)
          if (save) btn('savePlan').click()
        } catch (e) {
          $('zoneError').textContent = message(e)
          $('zoneError').hidden = false
        }
      }
      $('flatForm').onsubmit = e => {
        e.preventDefault()
        submit(false)
      }
      $('zoneSave').onclick = () => submit(true)
      if (g) $('zoneClear').onclick = () => apply()
    },
  }
}

import { groupPicker } from './group-picker.ts'
import { $, btn, bytes, esc, input } from './ui.ts'
import { MAX_FILE, message, type Group } from './model.ts'
import { linkedGroups, type Project } from './project.ts'

export interface Selection {
  groups: Group[]
  active: number
}
const size = (g: Group) => g.containerBytes ?? g.size
const limit = '最多附带 256 MiB 数据'
export function offerAttachments(project: Project, { groups, active }: Selection) {
  const root = $('projectFiles')
  const unavailable = (why: string) => {
    root.innerHTML = '<p>' + esc(why) + '</p>'
    return () => undefined
  }
  let required: Set<number>
  try {
    required = linkedGroups(project, groups, active)
  } catch (e) {
    return unavailable(message(e))
  }
  if ([...required].some(id => groups[id].pointPage)) return unavailable('分段点云请另存原始文件。')
  const selected = new Set(required)
  const total = () => [...selected].reduce((n, id) => n + size(groups[id]), 0)
  if (total() > MAX_FILE) return unavailable('数据超过 256 MiB，请另存原始文件。')
  root.innerHTML = `<label><input type="checkbox" id="packSources"><span>附带原始文件</span><output id="packSize"></output></label>
    <details id="packChoices" hidden><summary id="packCount"></summary>
    <div id="packSelection"></div>
    </details>`
  const toggle = input('packSources')
  const choices = $<HTMLDetailsElement>('packChoices')
  const accept = btn('projectAccept')
  const sorted = groups.slice().sort((a, b) => Number(required.has(b.id)) - Number(required.has(a.id)))
  const refresh = () => {
    const sum = total()
    choices.hidden = !toggle.checked || groups.length < 2
    $('packCount').textContent = '数据组 ' + selected.size + ' / ' + groups.length
    accept.disabled = toggle.checked && sum > MAX_FILE
    accept.textContent = toggle.checked ? '保存 ZIP' : '保存'
    $('packSize').textContent = accept.disabled ? limit : bytes(sum)
    $('packSize').classList.toggle('error', accept.disabled)
  }
  choices.ontoggle = () => {
    if (!choices.isConnected || !choices.open || $('packSelection').childElementCount) return
    groupPicker('pack', sorted, selected, refresh, {
      locked: g => required.has(g.id) || !!g.pointPage || size(g) > MAX_FILE,
      detail: g => bytes(size(g)),
    })
  }
  toggle.onchange = refresh
  refresh()
  return () => (toggle.checked ? [...selected].sort((a, b) => a - b) : undefined)
}

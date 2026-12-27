import { displayName, relativeNames, type Group } from './model.ts'
import { $, input, esc, all } from './ui.ts'

/** Shared by batches, project archives and labelled training. A filter narrows both bulk
 * operations, including items outside the currently rendered page. */
export function groupPicker(
  kind: 'batch' | 'train' | 'pack',
  groups: Group[],
  selected: Set<number>,
  changed = () => {},
  fields?: { locked: (g: Group) => boolean; detail: (g: Group) => string },
) {
  const id = (suffix: string) => kind + suffix
  const host = $(id('Selection'))
  host.classList.add('groupSelection')
  const compact = kind === 'pack' && groups.length <= 6
  host.innerHTML = `<div class="batchLine" ${compact ? 'hidden' : ''}><input id="${id('Search')}" type="search" placeholder="筛选数据组" aria-label="筛选数据组"><span id="${id('Chosen')}"></span><button id="${id('All')}">全选</button><button id="${id('None')}">清空</button></div>
      <div class="groupOptions" id="${id('Options')}"></div>`
  const options = $(id('Options'))
  const count = () => {
    $(id('Chosen')).textContent = '已选 ' + selected.size + ' 组'
    changed()
  }
  const search = input(id('Search'))
  const max = 300
  let limit = max
  const names = kind === 'train' ? relativeNames(groups, '/') : groups.map(displayName)
  const choices = groups.map((g, i) => ({
    id: g.id,
    name: names[i],
    locked: fields?.locked(g),
    group: g,
  }))
  const show = () => {
    const filter = search.value.trim().toLowerCase()
    const data = choices.filter(g => g.name.toLowerCase().includes(filter))
    const more = data.length > limit
    options.innerHTML =
      data
        .slice(0, limit)
        .map(
          g =>
            `<label><input type="checkbox" data-target="${g.id}" ${selected.has(g.id) ? 'checked' : ''} ${g.locked ? 'disabled' : ''}><span>${esc(g.name)}</span>${fields ? '<small>' + esc(fields.detail(g.group)) + '</small>' : ''}</label>`,
        )
        .join('') +
      (more
        ? `<button id="${id('More')}">显示更多 · ${limit} / ${data.length}</button>`
        : data.length
          ? ''
          : '<small>无匹配</small>')
    if (more)
      $(id('More')).onclick = () => {
        limit += max
        show()
      }
    for (const el of all<HTMLInputElement>('[data-target]', options))
      el.onchange = () => {
        const n = Number(el.dataset.target)
        if (el.checked) selected.add(n)
        else selected.delete(n)
        count()
      }
    for (const include of [true, false]) {
      const action = $(id(include ? 'All' : 'None'))
      action.textContent = filter ? (include ? '选中匹配' : '移除匹配') : include ? '全选' : '清空'
      action.onclick = () => {
        for (const g of data) {
          if (g.locked) continue
          if (include) selected.add(g.id)
          else selected.delete(g.id)
        }
        show()
      }
    }
    count()
  }
  search.oninput = () => {
    limit = max
    show()
  }
  show()
}

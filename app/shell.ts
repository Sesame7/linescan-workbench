import { $, q, all, btn, icon, esc, input, bytes, pressed } from './ui.ts'
import { clamp, displayName, version, type Index, type Group } from './model.ts'
let menu: HTMLElement | undefined, anchor: HTMLElement | undefined
let drawerOwner: HTMLElement | undefined
/** Static containers outlive a dataset. Drop controls whose handlers captured its files or views. */
export function resetWorkspaceControls() {
  for (const id of ['modes', 'contextTools', 'locate', 'setItems', 'plotTools']) $(id).replaceChildren()
  $('locate').onkeydown = null
  const filter = input('filterGroups')
  filter.onkeydown = filter.oninput = null
  filter.value = ''
}
export function closeMenu() {
  if (menu) menu.hidden = true
  anchor?.setAttribute('aria-expanded', 'false')
  anchor = menu = undefined
}
export function closeDrawer() {
  $('drawer').hidden = true
  if (drawerOwner) pressed(drawerOwner, false)
  drawerOwner = undefined
  $('drawerBody').replaceChildren()
}
export function showDrawer(owner: HTMLElement, title: string, html: string, force = false) {
  const toggle = drawerOwner === owner
  closeDrawer()
  closeMenu()
  if (toggle && !force) return false
  drawerOwner = owner
  pressed(owner, true)
  $('drawer').hidden = false
  q('#drawer strong').textContent = title
  $('drawerBody').innerHTML = html
  return true
}
export function onDrawer(owner: HTMLElement) {
  return owner === drawerOwner
}
function showMenu(control: HTMLElement, menuId: string) {
  if (anchor === control) {
    closeMenu()
    return
  }
  closeMenu()
  closeDrawer()
  const rect = control.getBoundingClientRect()
  menu = $(menuId)
  menu.hidden = false
  menu.scrollTop = 0
  anchor = control
  anchor.setAttribute('aria-expanded', 'true')
  const w = menu.offsetWidth,
    h = menu.offsetHeight
  const left = control.closest('.primary')
    ? control.parentElement!.getBoundingClientRect().left
    : rect.left
  menu.style.left = clamp(left, 8, Math.max(8, innerWidth - w - 8)) + 'px'
  const below = innerHeight - rect.bottom - 6
  menu.style.top =
    clamp(
      below >= h || below > rect.top ? rect.bottom + 6 : rect.top - h - 6,
      8,
      Math.max(8, innerHeight - h - 8),
    ) + 'px'
  if (menuId === 'sets' && !input('filterGroups').hidden) input('filterGroups').focus()
  if (menuId === 'jump') q<HTMLInputElement>('#locate input').select()
}
export function bindMenus(before: (id: string) => void) {
  for (const el of all('[data-menu]')) {
    const id = el.dataset.menu!
    el.setAttribute('aria-controls', id)
    el.setAttribute('aria-expanded', 'false')
    el.onclick = () => {
      before(id)
      showMenu(el, id)
    }
  }
  $('closeDrawer').onclick = closeDrawer
  document.addEventListener('pointerdown', e => {
    const t = e.target as HTMLElement
    if (!menu?.contains(t) && !anchor?.contains(t)) closeMenu()
    if (
      drawerOwner &&
      !$('drawer').contains(t) &&
      !drawerOwner.contains(t) &&
      !t.closest('#stage,#overview,#graph,dialog[open]')
    )
      closeDrawer()
  })
  document.addEventListener('keydown', e => {
    if (document.querySelector('dialog[open]')) return
    if (e.key === 'Escape') {
      if (menu) {
        e.preventDefault()
        anchor?.focus()
        closeMenu()
      } else if (drawerOwner) {
        e.preventDefault()
        drawerOwner.focus()
        closeDrawer()
      }
    }
    if (!menu || menu.id === 'jump' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'Tab') {
      if (menu.contains(document.activeElement)) anchor?.focus()
      closeMenu()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    if (e.target instanceof HTMLInputElement && (e.key === 'Home' || e.key === 'End')) return
    const choices = all<HTMLButtonElement>('button:enabled:not([hidden])', menu).filter(
      x => x.offsetParent,
    )
    const n = choices.length
    if (!n) return
    const i = choices.indexOf(document.activeElement as HTMLButtonElement)
    let next = (i + 1) % n
    if (e.key === 'Home') next = 0
    if (e.key === 'End') next = n - 1
    if (e.key === 'ArrowUp') next = i <= 0 ? n - 1 : i - 1
    choices[next].focus()
    e.preventDefault()
  })
  window.addEventListener('resize', closeMenu)
}
export function listGroups(index: Index, active: number, choose: (id: number) => void) {
  const filter = input('filterGroups')
  filter.value = ''
  filter.hidden = index.groups.length < 7
  function refresh(start?: number) {
    const term = filter.value.trim().toLowerCase()
    const matches = index.groups.filter(g =>
      (g.path + '/' + (g.displayName ?? g.name)).toLowerCase().includes(term),
    )
    const perPage = 180
    const offset = start ?? (term ? 0 : Math.floor(active / perPage) * perPage)
    const choices = matches.slice(offset, offset + perPage)
    const list = $('setItems')
    list.innerHTML = choices
      .map(g => {
        const which =
          g.kind === 'points'
            ? 'cloud'
            : g.kind === 'table'
              ? 'wave'
              : g.kind === 'sequence'
                ? 'sample'
                : 'image'
        const label = g.path ? g.path.split('/').slice(-3).join(' / ') : ''
        const detail = [label, g.files > 1 ? g.files + ' 文件' : '', bytes(g.size)]
          .filter(Boolean)
          .join(' · ')
        return `<button data-group="${g.id}" aria-pressed="${g.id === active}" title="${esc(g.path + '/' + g.name)}">${icon(which)}<div><b>${esc(g.displayName ?? g.name)}</b><small>${esc(detail)}</small></div>${g.id === active ? icon('check') : ''}</button>`
      })
      .join('')
    if (offset > 0) list.insertAdjacentHTML('afterbegin', '<button id="prevSets">上一页</button>')
    if (offset + perPage < matches.length)
      list.insertAdjacentHTML('beforeend', '<button id="nextSets">下一页</button>')
    if ($('prevSets')) $('prevSets').onclick = () => refresh(offset - perPage)
    if ($('nextSets')) $('nextSets').onclick = () => refresh(offset + perPage)
    list.scrollTop = 0
    for (const el of all('[data-group]', list))
      el.onclick = () => {
        closeMenu()
        const id = Number(el.dataset.group)
        if (id !== active) choose(id)
      }
    requestAnimationFrame(() => q('[aria-pressed=true]', list)?.scrollIntoView({ block: 'nearest' }))
  }
  filter.oninput = () => refresh()
  filter.onkeydown = e => {
    if (e.key === 'Enter') q('[data-group]', $('setItems'))?.click()
  }
  refresh()
}
export function title(group?: Group, count = 0) {
  document.body.classList.toggle('active', !!group)
  if (!group) document.body.classList.remove('has-modes')
  $('landing').hidden = !!group
  $('workspace').hidden = !group
  const name = group ? displayName(group) : ''
  $('fileTitle').textContent = name
  btn('switcher').title = name
  btn('switcher').disabled = count < 2
  q('i', $('switcher')).hidden = count < 2
  document.title = (name ? name + ' · ' : '') + 'LineScan Workbench'
}
export function about() {
  showDrawer(
    btn('info'),
    'LineScan Workbench · v' + version,
    `<fieldset><h3>本地查看</h3><p>选择文件、文件夹或将数据拖入窗口。读取和处理在当前浏览器完成。</p></fieldset>
    <fieldset><h3>支持格式</h3><dl class="long">
    <dt>图像</dt><dd>BMP · PNG · JPEG · WebP</dd>
    <dt>数值图</dt><dd>TIFF · NPY / NPZ · PGM · PFM · RAW</dd>
    <dt>轮廓</dt><dd>CSV · TSV · TXT · ASC</dd>
    <dt>点云与网格</dt><dd>PLY · PCD · LAS · LAZ · XYZ · XYZI · PTS · OBJ · STL</dd>
    <dt>压缩包</dt><dd>ZIP · 存储或 Deflate</dd>
    </dl></fieldset>
    <details><summary>序列与通道</summary><p>同目录的连续编号按数值排序。以 _R、_X 结尾的文件按编号配对。相同前缀的 _gray、_height 和 _depth 也可识别。</p><p>表格可在数据详情中切换为数值矩阵、XZ 截面或 XYZ 坐标。单个文件最大 256 MiB，文本最大 128 MiB。单独打开的 RAW、LAS 和 LAZ 支持大文件分段。LAZ 支持点格式 0–3、6–8。</p></details>
    <details><summary>快捷键</summary>${shortcuts()}</details>
    <details><summary>软件许可</summary><pre>${esc($('licenses').textContent ?? '')}</pre></details>`,
  )
}
export function shortcuts() {
  return `<dl class="long"><dt>缩放 / 平移</dt><dd>滚轮 / 拖动</dd><dt>适应 / 原始像素</dt><dd>F / 1</dd><dt>切换数据</dt><dd>[ / ]</dd><dt>定位</dt><dd>J</dd><dt>剖面 / 选区</dt><dd>P / R</dd><dt>测量 / 连续测量</dt><dd>M / B</dd><dt>采集检查 / 点云处理</dt><dd>Q / T</dd><dt>分析工具 / 标注</dt><dd>K / N</dd><dt>区域检测 / 批量检测</dt><dd>D / A</dd><dt>三维联动 / 三角网</dt><dd>L / G</dd><dt>采集校对</dt><dd>C</dd><dt>撤销一点 / 清空</dt><dd>Backspace / Delete</dd><dt>显示 / 详情</dt><dd>S / I</dd><dt>点云平移</dt><dd>右键拖动</dd></dl>`
}

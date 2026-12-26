import { check, message } from './model.ts'
import { $, btn, all, esc, icon, fmt, input, pressed, download } from './ui.ts'
import {
  decision,
  tally,
  statusText,
  names,
  type Item,
  type Run,
  type Choice,
  type Decision,
} from './suite.ts'
import {
  asValue,
  change,
  location,
  summaryCSV,
  readHistory,
  skipped,
  reportHTML,
  spark,
  type Comparison,
} from './batch-output.ts'

export type Follow = (args: Choice, t: Item, line?: number) => void
export interface ResultState {
  run: Run
  old?: Comparison
  page: number
  filter: 'all' | Decision
}
export function renderResults(state: ResultState, follow: Follow, edit: () => void, pack: () => void) {
  const { run, old } = state
  const counts = tally(run),
    name = run.suite.name
  const tile = (s: Decision | 'all', n: number) =>
    `<button data-filter="${s}">${s === 'all' ? '全部' : statusText[s]} <b>${n}</b></button>`
  const missing = skipped(run)
  const head = `<div class="batchLine"><strong>${esc(name)}</strong><div class="batchActions">
    <input hidden type="file" id="historyFile" accept=".json">
    <button id="compareHistory" title="载入报告包中的 run.json">${old ? '清除对照' : '历史对照'}</button><button id="batchEdit">${icon('tune')}调整方案</button>
  </div></div>
  <div id="batchFilters">${tile('all', run.groups.length)}${Object.entries(counts)
    .filter(([, n]) => n)
    .map(([s, n]) => tile(s as Decision, n))
    .join('')}</div>
  ${old ? `<small>对照 ${esc(new Date(old.time).toLocaleString())} · Δ 均值变化 · ${old.groups.filter(Boolean).length} 组匹配</small>` : ''}
  ${missing ? `<small class="dWarning">${missing} 项明细超出存档上限，已保留汇总。</small>` : ''}`
  $('batchMain').innerHTML =
    `<div class="batchInfo">${head}<div class="batchLabels"><span>检测项</span><span>逐行趋势</span><span>均值 / 范围</span><span>结果</span></div></div><div class="batchScroll" id="batchGroups"></div>`
  $('batchFoot').innerHTML = `<div id="batchPages"></div><div class="batchActions">
    <button id="batchCSV">汇总 CSV</button>
    <button id="batchHTML">报告 HTML</button>
    <button class="solid" id="batchZip">${icon('save')}报告包</button>
  </div>`
  $('batchEdit').onclick = edit
  $('compareHistory').onclick = () => {
    if (old) {
      state.old = undefined
      renderResults(state, follow, edit, pack)
    } else input('historyFile').click()
  }
  const history = input('historyFile')
  history.onchange = async () => {
    const file = history.files?.[0]
    if (!file) return
    history.value = ''
    try {
      check(file.size <= 64 * 1024 * 1024, '历史记录过大')
      const text = await file.text()
      if (!history.isConnected) return
      state.old = readHistory(run, text)
      $('batchError').hidden = true
      renderResults(state, follow, edit, pack)
    } catch (e) {
      if (history.isConnected) {
        $('batchError').textContent = message(e)
        $('batchError').hidden = false
      }
    }
  }
  $('batchCSV').onclick = () => download(summaryCSV(run, old), name + '-summary.csv')
  $('batchHTML').onclick = () =>
    download(
      new Blob([reportHTML(run, old)], { type: 'text/html;charset=utf-8' }),
      name + '-report.html',
    )
  $('batchZip').onclick = pack
  const pages = () => {
    const items = run.groups
      .map((g, i) => ({ g, i, d: decision(g.items) }))
      .filter(g => state.filter === 'all' || state.filter === g.d)
    const size = Math.max(3, Math.min(24, Math.floor(90 / run.suite.tasks.length)))
    const a = state.page * size,
      el = $('batchGroups')
    el.innerHTML = items
      .slice(a, a + size)
      .map(
        ({ g, i, d }) => `<section data-group-index="${i}">
      <div class="batchGroup"><strong>${esc(g.name)}</strong><b class="batchStatus ${d}">${statusText[d]}</b></div>
      ${g.items
        .map((r, j) => {
          const t = run.suite.tasks[j],
            view = r.status !== 'error' && r.status !== 'skip'
          const detail = [r.note, location(r)].filter(Boolean).join(' · ')
          const value = r.mean === undefined ? '' : asValue(r.mean, r.unit)
          const range =
            r.min !== undefined && r.max !== undefined && r.max !== r.min
              ? fmt(r.min, 4) + ' – ' + fmt(r.max, 4)
              : ''
          const previous = old
            ? ' <small class="batchPrevious">' + esc(change(r, old, i, j) || '无对应记录') + '</small>'
            : ''
          return `<button class="batchRow" data-check="${i}-${j}" ${view ? 'title="打开并复测"' : 'disabled'}>
          <span><strong>${esc(t.name)}</strong><small>${esc(r.metric ?? names[t.plan.action.kind])}</small></span>
          <span class="batchSpark ${r.status}">${spark(r)}</span>
          <span><b>${value ? esc(value) : ''}</b><small>${esc(range)}</small></span>
          <span><b class="batchStatus ${r.status}">${statusText[r.status]}</b><small>${esc(detail)}</small>${previous}</span>
          ${view ? icon('next') : ''}</button>`
        })
        .join('')}</section>`,
      )
      .join('')
    el.scrollTop = 0
    for (const b of all<HTMLButtonElement>('[data-check]', el))
      b.onclick = () => {
        const [i, j] = b.dataset.check!.split('-').map(Number)
        follow(run.groups[i].args, run.suite.tasks[j], run.groups[i].items[j].line)
      }
    for (const b of all('[data-filter]', $('batchFilters'))) {
      pressed(b, b.dataset.filter === state.filter)
      b.onclick = () => {
        state.filter = b.dataset.filter as ResultState['filter']
        state.page = 0
        pages()
      }
    }
    const count = Math.ceil(items.length / size)
    $('batchPages').innerHTML =
      count <= 1
        ? ''
        : `<button class="icon" id="batchPrev" aria-label="上一页">${icon('prev')}</button>${state.page + 1} / ${count}<button class="icon" id="batchNext" aria-label="下一页">${icon('next')}</button>`
    if (count > 1) {
      btn('batchPrev').disabled = state.page === 0
      btn('batchNext').disabled = state.page + 1 === count
      $('batchPrev').onclick = () => {
        state.page--
        pages()
      }
      $('batchNext').onclick = () => {
        state.page++
        pages()
      }
    }
  }
  pages()
}

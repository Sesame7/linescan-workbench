import { check, message } from './model.ts'
import { differentNames, historical, historyCSV, loadHistory } from './history.ts'
import { historySpark, spark } from './spark.ts'
import { pictureCount } from './report-figures.ts'
import { evaluationTable, evaluationCSV } from './mask-report.ts'
import { imageResult, pixelSummary, type ReviewFilter } from './scores.ts'
import { $, btn, all, esc, icon, fmt, input, pressed, download } from './ui.ts'
import {
  decision,
  tally,
  statusText,
  names,
  product,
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
  skipped,
  reportHTML,
  type Comparison,
} from './batch-output.ts'

export type Follow = (
  args: Choice,
  t?: Item,
  line?: number,
  audit?: ReviewFilter,
  generator?: Item,
) => void
export interface ResultState {
  run: Run
  old?: Comparison
  page: number
  filter: 'all' | 'evaluated' | Decision | ReviewFilter
}
export function renderResults(state: ResultState, follow: Follow, edit: () => void, pack: () => void) {
  const { run, old } = state
  const counts = tally(run),
    name = run.suite.name
  const labels = {
    ...statusText,
    all: '全部',
    evaluated: '模型评估',
    unmatched: '未命中',
    alarm: '无前景误报',
  }
  const single = run.suite.tasks.length === 1
  const multiple = !!old?.earlier
  const trends = multiple || run.groups.some(g => g.items.some(r => r.trend?.length))
  const heading =
    single && run.suite.tasks[0].name !== name ? name + ' · ' + run.suite.tasks[0].name : name
  const tile = (s: ResultState['filter'], n: number) =>
    `<button data-filter="${s}">${labels[s]} <b>${n}</b></button>`
  const table = evaluationTable(run)
  const evaluated = run.groups.filter(g => g.items.some(it => it.seenTraining === false && it.score))
  const maskFilter = (s: ReviewFilter) => {
    const count = run.groups.filter(g => g.items.some(it => imageResult(it.score) === s)).length
    return count ? tile(s, count) : ''
  }
  const missing = skipped(run)
  const photos = pictureCount(run)
  const head = `<div class="batchLine"><strong>${esc(heading)}</strong><div class="batchActions">
    <input hidden type="file" id="historyFile" accept=".json" multiple>
    <button id="compareHistory" title="载入报告包中的 run.json">${old ? '清除对照' : '历史对照'}</button><button id="batchEdit">${icon('tune')}调整方案</button>
  </div></div>
  <div id="batchFilters">${tile('all', run.groups.length)}${Object.entries(counts)
    .filter(([, n]) => n)
    .map(([s, n]) => tile(s as Decision, n))
    .join(
      '',
    )}${evaluated.length && evaluated.length < run.groups.length ? tile('evaluated', evaluated.length) : ''}${table ? maskFilter('unmatched') + maskFilter('alarm') : ''}</div>
    ${table ? `<details id="batchMasks"><summary>参考掩膜核对</summary><div>${table}</div><button id="batchMaskCSV">核对 CSV</button></details>` : ''}
  ${old?.earlier ? `<small>${old.earlier.length + 1} 份历史 · Δ 对上次 · σ 为历史样本标准差</small>` : old ? `<small>对照 ${esc(new Date(old.time).toLocaleString())} · Δ 均值变化 · ${old.groups.filter(Boolean).length} 组匹配</small>` : ''}
  ${photos ? `<small>${photos}</small>` : ''}
  ${differentNames(old) ? '<small class="dWarning">单组名称不同，请确认测量对象一致。</small>' : ''}
  ${missing ? `<small class="dWarning">${missing} 项明细超出存档上限，已保留汇总。</small>` : ''}`
  $('batchMain').innerHTML =
    `<div class="batchInfo">${head}<div class="batchLabels ${trends ? '' : 'noTrend'}"><span>${single ? '数据组' : '检测项'}</span><span>${multiple ? '历次均值' : '逐行趋势'}</span><span>${multiple ? '本次 / 历史 σ' : '均值 / 范围'}</span><span>结果</span></div></div><div class="batchScroll ${trends ? '' : 'noTrend'} ${single ? 'oneTask' : ''}" id="batchGroups"></div>`
  $('batchFoot').innerHTML = `<div id="batchPages"></div><div class="batchActions">
    ${multiple ? '<button id="pastCSV">历史 CSV</button>' : ''}<button id="batchCSV">汇总 CSV</button>
    <button id="batchHTML">报告 HTML</button>
    <button class="solid" id="batchZip">${icon('save')}报告包</button>
  </div>`
  $('batchEdit').onclick = edit
  if (table) $('batchMaskCSV').onclick = () => download(evaluationCSV(run)!, name + '-evaluation.csv')
  $('compareHistory').onclick = () => {
    if (old) {
      state.old = undefined
      renderResults(state, follow, edit, pack)
    } else input('historyFile').click()
  }
  const history = input('historyFile')
  history.onchange = async () => {
    const files = Array.from(history.files ?? [])
    if (!files.length) return
    history.value = ''
    btn('compareHistory').disabled = true
    try {
      const old = await loadHistory(run, files, (file, limit) => {
        check(file.size <= limit, '历史记录过大')
        return file.text()
      })
      if (!history.isConnected) return
      state.old = old
      $('batchError').hidden = true
      renderResults(state, follow, edit, pack)
    } catch (e) {
      if (history.isConnected) {
        $('batchError').textContent = message(e)
        $('batchError').hidden = false
        btn('compareHistory').disabled = false
      }
    }
  }
  if (old?.earlier) $('pastCSV').onclick = () => download(historyCSV(run, old), name + '-history.csv')
  $('batchCSV').onclick = () => download(summaryCSV(run, old), name + '-summary.csv')
  $('batchHTML').onclick = () =>
    download(
      new Blob([reportHTML(run, old)], { type: 'text/html;charset=utf-8' }),
      name + '-report.html',
    )
  $('batchZip').onclick = pack
  const pages = () => {
    const audit = state.filter === 'unmatched' || state.filter === 'alarm' ? state.filter : undefined
    const items = run.groups
      .map((g, i) => ({ g, i, d: decision(g.items) }))
      .filter(({ g, d }) =>
        audit
          ? g.items.some(it => imageResult(it.score) === audit)
          : state.filter === 'evaluated'
            ? g.items.some(it => it.seenTraining === false && it.score)
            : state.filter === 'all' || state.filter === d,
      )
    const size = Math.max(3, Math.min(24, Math.floor(90 / run.suite.tasks.length)))
    const a = state.page * size,
      el = $('batchGroups')
    el.innerHTML = items
      .slice(a, a + size)
      .map(
        ({ g, i, d }) => `<section data-group-index="${i}">
      ${single ? '' : `<div class="batchGroup"><strong>${esc(g.displayName ?? g.name)}</strong><b class="batchStatus ${d}">${statusText[d]}</b></div>`}
      ${g.items
        .map((r, j) => {
          const t = run.suite.tasks[j],
            view = r.status !== 'error' && r.status !== 'skip'
          const result = imageResult(r.score)
          const auditLabel =
            result === 'unmatched'
              ? '未命中'
              : result === 'alarm'
                ? '无前景误报'
                : result === 'unscored'
                  ? '无法核对'
                  : ''
          const detail = r.score
            ? pixelSummary(r.score)
            : [r.note, location(r)].filter(Boolean).join(' · ')
          const value = r.mean === undefined ? '' : asValue(r.mean, r.unit)
          const past = historical(old, i, j, r)
          const range = past
            ? 'σ ' + fmt(past.sd, 5) + ' · ' + past.n + '/' + (past.series.length - 1)
            : r.min !== undefined && r.max !== undefined && r.max !== r.min
              ? fmt(r.min, 4) + ' – ' + fmt(r.max, 4)
              : ''
          const metric = r.metric ?? names[t.plan.action.kind]
          const previous = old
            ? ' <small class="batchPrevious">' + esc(change(r, old, i, j) || '无对应记录') + '</small>'
            : ''
          return `<button class="batchRow" data-check="${i}-${j}" ${view ? 'title="打开并复测"' : 'disabled'}>
          <span><strong>${esc(single ? (g.displayName ?? g.name) : t.name)}</strong>${single || (!t.from && metric === t.name) ? '' : `<small>${t.from ? product(run.suite.tasks[0].plan) + ' · ' : ''}${esc(metric)}</small>`}</span>
          <span class="batchSpark ${r.status}">${past ? historySpark(past) : spark(r)}</span>
          <span><b>${value ? esc(value) : ''}</b><small>${esc(range)}</small></span>
          <span><b class="batchStatus ${r.status}">${statusText[r.status]}</b>${auditLabel ? ` <b class="batchStatus review">· ${auditLabel}</b>` : ''}<small>${esc(detail)}</small>${previous}</span>
          ${view ? icon('next') : ''}</button>`
        })
        .join('')}</section>`,
      )
      .join('')
    el.scrollTop = 0
    for (const b of all<HTMLButtonElement>('[data-check]', el))
      b.onclick = () => {
        const [i, j] = b.dataset.check!.split('-').map(Number)
        const item = run.groups[i].items[j]
        follow(
          run.groups[i].args,
          run.suite.tasks[j],
          item.line,
          imageResult(item.score) === audit ? audit : undefined,
          run.suite.tasks[j].from ? run.suite.tasks[0] : undefined,
        )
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

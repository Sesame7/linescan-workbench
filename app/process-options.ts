import { $, btn, input, all, fmt, comma } from './ui.ts'
import { closeDrawer, showDrawer } from './shell.ts'
import type { Parameters, Processed } from './processing.ts'
import type { Direction, Link } from './partition.ts'
import { checkedPartRule, dimensions, type PartRule } from './part-rule.ts'
import { message } from './model.ts'

export const directions = {
  both: '基准两侧',
  positive: '仅正向',
  negative: '仅负向',
  objects: '空间聚类',
}
const links = { grid: '扫描相邻', projection: '投影距离', space: '三维距离' }
export function options(
  owner: HTMLButtonElement,
  params: Parameters,
  initial: Parameters,
  result: Processed | undefined,
  ordered: boolean,
  unit: string,
  apply: (p: Parameters) => void,
) {
  type Control = 'neighbors' | 'search' | 'tolerance' | 'offset' | 'radius' | 'minimum'
  const field = (key: Control, label: string, rule: string) => {
    const val = result?.settings[key]
    const p = val === undefined ? '自动' : '自动 ' + fmt(val, 4)
    return `<label class="form-row" id="row-${key}">${label}<input type="number" id="cloud-${key}" ${rule} value="${params[key] ?? ''}" placeholder="${p}"></label>`
  }
  const choices = (dict: Record<string, string>, selected: string) =>
    Object.entries(dict)
      .map(([k, v]) => `<option value="${k}" ${selected === k ? 'selected' : ''}>${v}</option>`)
      .join('')
  const pos = 'min="0" step="any"'
  const html = `<div id="pipeline">
    <fieldset>
      <h3>去噪</h3>
      ${field('neighbors', '最少邻点', 'min="0" max="100" step="1" required')}
      ${field('search', '邻域半径', pos)}
    </fieldset>
    <fieldset>
      <h3>区域提取</h3>
      <label class="form-row">范围<select id="cloud-direction">${choices(directions, params.direction)}</select></label>
      ${field('tolerance', '基准面容差', pos)}
      ${field('offset', '高度阈值', pos)}
      <label class="form-row" id="row-link">连通方式<select id="cloud-link">${choices(ordered ? links : { projection: links.projection, space: links.space }, params.link)}</select></label>
      ${field('radius', '连接半径', pos)}
      ${field('minimum', '最少区域点数', 'min="1" max="6000000" step="1"')}
      <p id="processRule"></p>
    </fieldset>
    <details id="partCriteria" ${params.rule ? 'open' : ''}>
      <summary>区域判定</summary>
      <label class="form-row">指标<select id="partMetric">${choices({ none: '不判定', ...dimensions }, params.rule?.metric ?? 'none')}</select></label>
      <label class="form-row">下限<input id="partLow" type="number" step="any" placeholder="不限" value="${params.rule?.low ?? ''}"></label>
      <label class="form-row">上限<input id="partHigh" type="number" step="any" placeholder="不限" value="${params.rule?.high ?? ''}"></label>
    </details>
    <p id="processInputError" class="danger" hidden></p>
    <div class="pair"><button id="processReset">恢复默认</button><button id="processApply" class="solid">应用</button></div>
    <details><summary>本次处理</summary>
      ${
        result
          ? `<dl>
      <dt>输入点</dt><dd>${comma(result.labels.length)}</dd><dt>保留点</dt><dd>${comma(result.labels.length - result.removed)}</dd>
      <dt>参考间距</dt><dd>${fmt(result.spacing, 5)}</dd>${
        result.datum
          ? `<dt>基准内点</dt><dd>${comma(result.datum.support)}</dd>
      <dt>拟合 RMS</dt><dd>${fmt(result.datum.rms, 5)}</dd>
      <dt>法向量</dt><dd>${[result.datum.normal.x, result.datum.normal.y, result.datum.normal.z].map(n => fmt(n, 4)).join(' · ')}</dd>`
          : ''
      }
      <dt>候选点</dt><dd>${comma(result.candidate)}</dd><dt>略去的小区域</dt><dd>${comma(result.suppressed)}</dd>
      </dl>`
          : ''
      }<p>距离按${unit}计算。留空使用自动值。恢复默认会清除手选基准点。</p></details>
  </div>`
  if (!showDrawer(owner, '处理参数 · ' + unit, html)) return
  const direction = $<HTMLSelectElement>('cloud-direction'),
    link = $<HTMLSelectElement>('cloud-link')
  const update = () => {
    const objects = direction.value === 'objects'
    $('row-link').hidden = $('row-offset').hidden = $('row-tolerance').hidden = objects
    $('row-search').hidden = input('cloud-neighbors').valueAsNumber === 0
    $('row-radius').hidden = !objects && link.value === 'grid'
    $('processRule').textContent = objects
      ? '跳过基准面，按三维距离聚类。'
      : '按到基准面的有向距离提取，正负两侧分开计算。'
  }
  const metric = $<HTMLSelectElement>('partMetric')
  const limits = () => {
    input('partLow').parentElement!.hidden = input('partHigh').parentElement!.hidden =
      metric.value === 'none'
    metric.querySelector<HTMLOptionElement>('[value=height]')!.disabled = direction.value === 'objects'
  }
  metric.onchange = () => {
    input('partLow').value = input('partHigh').value = ''
    limits()
  }
  limits()
  direction.onchange = () => {
    if (metric.value === 'height' && direction.value === 'objects') metric.value = 'none'
    limits()
    update()
  }
  link.onchange = input('cloud-neighbors').oninput = update
  update()
  const submit = () => {
    const q = { ...params, direction: direction.value as Direction, link: link.value as Link }
    for (const el of all<HTMLInputElement>('input[type=number][id^=cloud-]', $('pipeline'))) {
      const key = el.id.slice(6) as Control
      if (el.parentElement!.hidden) continue
      const val = el.valueAsNumber
      if (!el.checkValidity() || (['search', 'tolerance', 'radius'].includes(key) && val <= 0)) {
        el.focus()
        $('processInputError').hidden = false
        $('processInputError').textContent =
          key === 'neighbors'
            ? '邻点数应为 0 到 100 的整数'
            : key === 'minimum'
              ? '最少点数应为 1 到 600 万的整数'
              : key === 'offset'
                ? '高度阈值不能为负'
                : '请输入大于零的距离，或留空使用自动值'
        return
      }
      if (key === 'neighbors') q.neighbors = val
      else q[key] = el.value === '' ? null : val
    }
    try {
      delete q.rule
      const value = (id: string) =>
        input(id).value === '' && !input(id).validity.badInput ? null : input(id).valueAsNumber
      if (metric.value !== 'none')
        q.rule = checkedPartRule(
          { metric: metric.value as PartRule['metric'], low: value('partLow'), high: value('partHigh') },
          q.direction === 'objects',
        )
    } catch (e) {
      $('processInputError').hidden = false
      $('processInputError').textContent = message(e)
      $<HTMLDetailsElement>('partCriteria').open = true
      return
    }
    closeDrawer()
    apply(q)
  }
  btn('processApply').onclick = submit
  btn('processReset').onclick = () => {
    closeDrawer()
    apply(initial)
  }
  $('pipeline').onkeydown = e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      submit()
    }
  }
}

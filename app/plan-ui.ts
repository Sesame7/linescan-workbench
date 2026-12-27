import { displayLabel } from './locale.ts'
import { $, btn, download, esc, fmt, toast, modalTask } from './ui.ts'
import { message } from './model.ts'
import { fieldsFor, seriesTools, metricsFor, zoneMetric, levelLabel } from './series.ts'
import { contourLabel } from './contour.ts'
import { directions } from './process-options.ts'
import { makePlan, readPlan, type Plan, type PlanAction } from './plan.ts'
import { closeDrawer, closeMenu } from './shell.ts'
import type { Workspace } from './workspace.ts'
import { references, signs } from './surface.ts'
import { ridgeDetails } from './ridge.ts'
import { dimensions } from './part-rule.ts'

import { names } from './suite.ts'
import { patternDescription } from './pattern.ts'
import { flatnessDescription } from './flatness.ts'
import { featureDescription, heightUnit } from './feature.ts'
import { poses } from './point-pair.ts'
import { registrationDialog } from './registration-ui.ts'
import { laserDescription } from './laser.ts'
export function currentPlan(ws: Workspace) {
  let action: PlanAction
  if (ws.series.active) action = { kind: 'series', ...ws.series.selection() }
  else if (ws.ruler.flatness) action = { kind: 'flatness', spec: ws.ruler.flatness }
  else if (ws.measure?.patternSpec) action = { kind: 'pattern', spec: ws.measure.patternSpec }
  else if (ws.surface.subtool) action = ws.surface.subtool.action()
  else if (ws.surface.active) action = { kind: 'surface', spec: ws.surface.selection() }
  else if (ws.sync.canSave) action = ws.sync.action()
  else if (ws.process.canSavePlan) action = { kind: 'processing', ...ws.process.recipe }
  else if (ws.review.active) action = { kind: 'inspection', criteria: ws.review.rules }
  else throw new Error('请先选择检测任务')
  return makePlan(ws.ds, ws.settings, ws.ruler.scaleValues, action)
}
export function savePlan(ws: Workspace) {
  closeMenu()
  try {
    const plan = currentPlan(ws)
    const blob = new Blob([JSON.stringify(plan, null, 2) + '\n'], { type: 'application/json' })
    download(blob, ws.baseName + '-' + names[plan.action.kind] + '.lsw.json')
  } catch (e) {
    toast(message(e))
  }
}
function summary(ws: Workspace, p: Plan) {
  const a = p.action
  const pairs: [string, string][] = [['任务', names[a.kind]]]
  const { offset, missing, floor, ceiling } = p.settings
  if (a.kind === 'register') {
    const q = a.spec
    pairs.push(
      ['参考点云', q.reference],
      ['方式', poses[q.method] + (q.refine ? ' · 精配准' : '')],
      ['范围', '全部实测点'],
    )
    if (q.anchors) pairs.push(['对应点', q.anchors.length + ' 对 · 仅原点云'])
    if (q.keep) pairs.push(['拟合保留率', q.keep + '%'])
    pairs.push(['距离限', q.tolerance === null ? '未设限' : q.tolerance + ' ' + displayLabel(p.unit)])
    if (q.tolerance !== null) pairs.push(['双向最低覆盖率', q.minCoverage + '%'])
  } else if (a.kind === 'series') {
    const { channel, tool, pins, start, end } = a.spec
    const { metric, low, high, consecutive, minValid } = a.rule
    const m = metricsFor(fieldsFor(ws.ds, channel, tool, p.scale)).find(f => f.id === metric)!
    const unit = displayLabel(p.unit) ? ' ' + displayLabel(p.unit) : ''
    const limits =
      low === null
        ? high === null
          ? '未设限'
          : '≤ ' + high + unit
        : high === null
          ? '≥ ' + low + unit
          : low + ' – ' + high + unit
    pairs.push(
      [
        '通道',
        (channel === 'image' ? '灰度' : ws.ds.paired ? 'R / X' : '高度') + ' · ' + seriesTools[tool],
      ],
      ['列', pins.join('、')],
      ['扫描行', p.allLines ? '全部 · ' + end + ' 行' : start + ' – ' + (end - 1)],
      [m.name, zoneMetric(m.id) && high !== null ? '公差带宽 ' + high * 2 + unit : limits],
    )
    if (!zoneMetric(m.id) && (low !== null || high !== null))
      pairs.push(['连续行数', String(consecutive)])
    pairs.push(['最低有效率', minValid + '%'])
    const { tracking, edges } = a.spec
    if (a.spec.seam)
      pairs.push(
        ['凸起方向', a.spec.seam.sign === 1 ? '数值增大' : '数值减小'],
        [levelLabel(a.spec.tool), a.spec.seam.level + ' mm'],
      )
    if (a.spec.contour)
      pairs.push(
        ['参考截面', contourLabel(a.spec.contour)],
        ['比较方式', a.spec.contour.center ? '扣除中位差' : '直接比较'],
      )
    if (tracking)
      pairs.push(['横向跟踪', '±' + tracking.radius + ' 列 · ≥ ' + fmt(100 * tracking.minimum, 3) + '%'])
    if (edges)
      pairs.push(
        ['极性', edges.polarity === 'light' ? '亮带 / 凸起' : '暗带 / 凹槽'],
        ['原值阈值', String(edges.level ?? '自动')],
        ['最小对比度', String(edges.contrast)],
      )
  } else if (a.kind === 'laser') {
    const { roi: b, depth, zero, travel, transverse, calibration: c } = a.spec
    pairs.push(
      ['帧内列', b.left + ' – ' + (b.right - 1)],
      ['帧内行', b.top + ' – ' + (b.bottom - 1)],
      ['条件', laserDescription(a.spec)],
    )
    if (c) {
      pairs.push(
        ['标定范围', c.axis.low + ' – ' + c.axis.high + ' mm'],
        ['有效位置', c.valid + ' / ' + c.axis.length],
      )
      if (c.verification) pairs.push(['核验 RMS', fmt(c.verification.rms, 5) + ' mm'])
    } else pairs.push(['光条零位', zero + ' px'], ['位移比例', depth ? depth + ' mm/px' : '未标定'])
    if (travel) pairs.push(['扫描步长', travel + ' mm/帧'])
    if (transverse) pairs.push(['横向比例', transverse + ' mm/px'])
  } else if (a.kind === 'feature') {
    const { channel, box, model } = a.spec
    pairs.push(
      ['模板', (channel === 'height' ? '高度' : '灰度') + ' · ' + model.width + ' × ' + model.height],
      ['列', box.left + ' – ' + (box.right - 1)],
      ['扫描行', p.allLines ? '全部' : box.top + ' – ' + (box.bottom - 1)],
      ['条件', featureDescription(a.spec) + (a.spec.height ? ' ' + heightUnit(p.scale) : '')],
      ['方案内容', '含归一化模板特征'],
    )
  } else if (a.kind === 'surface') {
    const { channel, box, baseline, peer, sign, tolerance, level, minimum, minValid } = a.spec
    pairs.push(
      ['通道', channel === 'image' ? '灰度' : ws.ds.paired ? 'R / X' : '高度'],
      ['列', box.left + ' – ' + (box.right - 1)],
      ['扫描行', p.allLines ? '全部' : box.top + ' – ' + (box.bottom - 1)],
      [
        '基准',
        references[baseline] + (level === undefined ? '' : ' · ' + level + ' ' + displayLabel(p.unit)),
      ],
    )
    if (a.spec.model)
      pairs.push(
        [
          '训练图',
          a.spec.model.sources.length + ' 张 · 含前景 ' + a.spec.model.foregroundImages + ' 张',
        ],
        ['方案内容', '含树模型和训练文件指纹'],
      )
    if (a.spec.ridge) pairs.push(...ridgeDetails(a.spec.ridge))
    if (peer) {
      pairs.push([
        '参考件',
        (ws.ds.strip ? displayLabel(peer.name) : peer.name) + (peer.reverse ? ' · 反向' : ''),
      ])
      if (peer.pass) pairs.push(['定位', '过车配准'])
      else
        pairs.push(
          ['偏移', peer.dx + ' 列 · ' + peer.dy + ' 行'],
          ['搜索半径', peer.radius ? peer.radius + ' px' : '手动'],
        )
      if (peer.block)
        pairs.push([
          '比较',
          peer.block + ' × ' + peer.block + ' 中位数' + (peer.center ? ' · 扣除中位差' : ''),
        ])
    }
    pairs.push(
      [
        a.spec.model ? '分数阈值' : signs[sign],
        tolerance === null ? '自动筛查' : tolerance + ' ' + displayLabel(p.unit),
      ],
      [peer?.block ? '最小连片' : '最小面积', minimum + (peer?.block ? ' 块' : ' px')],
      [peer?.block ? '最低可比率' : '最低有效率', minValid + '%'],
    )
  } else if (a.kind === 'flatness') {
    const { box, rule } = a.spec
    pairs.push(
      ['列', box.left + ' – ' + (box.right - 1)],
      ['扫描行', p.allLines ? '全部' : box.top + ' – ' + (box.bottom - 1)],
      ['条件', flatnessDescription(rule)],
    )
  } else if (a.kind === 'pattern') {
    const { box, rule, sampleBand, channel } = a.spec
    pairs.push(
      ['通道', channel === 'image' ? '灰度' : '高度'],
      ['列', box.left + ' – ' + (box.right - 1)],
      ['扫描行', p.allLines ? '全部' : box.top + ' – ' + (box.bottom - 1)],
      [
        '信号',
        (sampleBand ? '隔 4 列中位数' : rule.along ? '逐行均值' : '逐列均值') +
          ' · ' +
          (rule.inverted ? '低谷' : '高峰'),
      ],
      ['条件', patternDescription(rule)],
      ['最低有效率', rule.minValid + '%'],
    )
  } else if (a.kind === 'timing') {
    const { interval, pulses, tolerance, direction, scale, require } = a.spec
    pairs.push(
      ['字段', { auto: '按文件', time: '时间戳', encoder: '编码器', both: '时间戳和编码器' }[require]],
      [
        '标称周期',
        interval
          ? interval + (a.spec.native === true ? ' 刻度' : ' µs')
          : a.spec.native
            ? '按内置时钟'
            : '按记录',
      ],
      ['每行脉冲', pulses ? String(pulses) : '按记录'],
      ['计数方向', direction === 0 ? '自动' : direction === 1 ? '递增' : '递减'],
      ['允许偏差', '±' + tolerance + '%'],
    )
    if (scale) pairs.push(['脉冲当量', scale + ' mm'])
    if (a.spec.sampling) {
      const { box } = a.spec.sampling
      if (a.spec.sampling.kind === 'ply') pairs.push(['实测点云', 'XYZ · mm'])
      else
        pairs.push(
          ['等距取样', a.spec.sampling.pitch + ' mm/行'],
          ['取样偏差', '≤ ' + a.spec.sampling.tolerance + ' mm'],
        )
      pairs.push([
        '范围',
        box
          ? '行 ' + box.top + ' – ' + (box.bottom - 1) + ' · 列 ' + box.left + ' – ' + (box.right - 1)
          : '全部',
      ])
    }
  } else if (a.kind === 'alignment') {
    const { box, windows, center, radius, tolerance } = a.spec
    pairs.push(
      ['列', box.left + ' – ' + (box.right - 1)],
      ['扫描行', p.allLines ? '全部' : box.top + ' – ' + (box.bottom - 1)],
      ['搜索范围', center + ' ± ' + radius + ' 行'],
      ['窗口数', String(windows)],
      ['目标偏移', offset + ' 行'],
      ['允许误差', tolerance === null ? '未设限' : '±' + tolerance + ' 行'],
    )
  } else if (a.kind === 'inspection') {
    const c = a.criteria
    if (ws.settings.image) pairs.push(['曝光占比', c.exposure + '%'], ['相对细节', c.detail + '%'])
    if (ws.settings.height)
      pairs.push(['有效率', c.coverage + '%'], ['轮廓差', c.jump === null ? '自动' : String(c.jump)])
    if (c.stripe != null) pairs.push(['固定窄条', c.stripe + '%'])
  } else {
    const { area, params: q } = a
    if (area)
      pairs.push(
        ['列', area.left + ' – ' + (area.right - 1)],
        ['扫描行', area.top + ' – ' + (area.bottom - 1)],
      )
    else pairs.push(['范围', '全部'])
    pairs.push(['分区', directions[q.direction]], ['单位', displayLabel(p.unit)])
    if (q.rule)
      pairs.push([dimensions[q.rule.metric], [q.rule.low ?? '不限', q.rule.high ?? '不限'].join(' – ')])
    if (q.direction !== 'objects')
      pairs.push(
        ['基准', q.fixed ? '固定基准面' : '自动拟合'],
        ['高度阈值', q.offset === null ? '自动' : String(q.offset)],
      )
  }
  if (offset && a.kind !== 'alignment') pairs.push(['高度偏移', offset + ' 行'])
  if (floor !== null || ceiling !== null)
    pairs.push(['筛选', [floor ?? '不限', ceiling ?? '不限'].join(' – ')])
  if (missing !== null) pairs.push(['无效值', String(missing)])
  const keys = { column: '列', pitch: '行', z: ws.ds.paired ? 'R' : 'Z', x: 'X', xyz: 'XYZ' }
  const scale = (Object.keys(keys) as (keyof typeof keys)[])
    .filter(k => p.scale[k])
    .map(k => keys[k] + ' ' + fmt(p.scale[k], 6))
    .join(' · ')
  if (a.kind !== 'laser') pairs.push(['标定', scale ? scale + ' mm' : '无'])
  return pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')
}
export function applyPlan(
  ws: Workspace,
  plan: Plan,
  locate?: number,
  audit?: import('./scores.ts').ReviewFilter,
) {
  if (plan.action.kind === 'register') return registrationDialog(ws, plan)
  ws.closeTools()
  Object.assign(ws.settings, plan.settings)
  ws.ruler.setScale(plan.scale)
  const a = plan.action
  if (a.kind !== 'processing') {
    ws.setMode(ws.settings.height ? (ws.settings.image ? 'compare' : 'height') : 'image')
  }
  ws.apply()
  if (a.kind === 'series') ws.series.open({ spec: a.spec, rule: a.rule }, true, locate)
  else if (a.kind === 'flatness') ws.ruler.loadFlatness(a.spec, locate !== undefined)
  else if (a.kind === 'pattern') ws.measure!.loadPattern(a.spec, locate !== undefined)
  else if (a.kind === 'feature') ws.surface.openFeature(a.spec, true, locate !== undefined)
  else if (a.kind === 'laser') ws.surface.openLaser(a.spec, true, locate)
  else if (a.kind === 'surface') ws.surface.open(a.spec, true, audit ?? locate !== undefined)
  else if (a.kind === 'alignment') ws.sync.open(a.spec, true, locate)
  else if (a.kind === 'timing') ws.sync.openTiming(a.spec, true, locate)
  else if (a.kind === 'inspection') ws.review.load(a.criteria, locate)
  else ws.process.load(a.params, a.area)
}
/** Validate before touching the open document. A plan can change metrological
 * calibration, so always preview the source, units and rule before applying. */
export function previewPlan(ws: Workspace, text: string) {
  const plan = readPlan(text, ws.ds)
  const a = plan.action
  const fixed = a.kind === 'processing' && a.params.fixed
  closeDrawer()
  closeMenu()
  const dialog = $<HTMLDialogElement>('planDialog')
  dialog.innerHTML = `<div class="drawerHead"><strong>载入检测方案</strong></div>
    <div class="rawOptions">
     <div class="rawTitle">${esc(ws.ds.displayName ?? ws.ds.name)}</div>
     <dl id="planSummary">${summary(ws, plan)}</dl>
     ${fixed ? '<p>固定基准面要求两次采集使用相同坐标系。</p>' : ''}
     <div class="pair"><button id="planCancel">取消</button><button id="planApply" class="solid">应用并运行</button></div>
    </div>`
  const { close } = modalTask(dialog, ws.signal)
  btn('planCancel').onclick = close
  btn('planApply').onclick = () => {
    close()
    if (!ws.signal.aborted) applyPlan(ws, plan)
  }
  dialog.showModal()
  btn('planApply').focus()
}

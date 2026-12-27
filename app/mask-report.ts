import type { Run } from './suite.ts'
import { csvBlob, row } from './csv.ts'
import { esc, fmt, comma } from './ui.ts'
import { imageResult, scoreCells, scoreColumns, scorePixels, type PixelCounts } from './scores.ts'

export function evaluateBatch(run: Run) {
  return run.suite.tasks.flatMap(({ name, plan }, j) => {
    if (plan.action.kind !== 'surface') return []
    const pixels: PixelCounts = { hit: 0, missed: 0, extra: 0, clear: 0, unknown: 0, unknownTarget: 0 }
    const images = { matched: 0, unmatched: 0, alarm: 0, empty: 0, unscored: 0 }
    let paired = 0,
      training = 0,
      errors = 0,
      predicted = 0
    for (const g of run.groups) {
      const r = g.items[j]
      if (r.maskIssue) errors++
      if (r.seenTraining) {
        training++
        continue
      }
      if (!r.score) continue
      const o = r.score
      paired++
      images[imageResult(o)!]++
      if (o.hit + o.extra) predicted++
      pixels.hit += o.hit
      pixels.extra += o.extra
      pixels.missed += o.missed
      pixels.clear += o.clear
      pixels.unknown += o.unknown
      pixels.unknownTarget += o.unknownTarget
    }
    if (!paired && !errors && !training) return []
    return [
      { name, pixels, images, paired, errors, predicted, training, omitted: run.groups.length - paired },
    ]
  })
}
export function evaluationCSV(run: Run) {
  const scores = evaluateBatch(run)
  if (!scores.length) return
  return csvBlob([
    row([
      'task',
      'paired',
      'not_compared',
      'mask_errors',
      'images_with_candidates',
      'images_matched',
      'images_unmatched',
      'negative_alarms',
      'negative_clear',
      'unscored',
      ...scoreColumns,
      'training_excluded',
    ]),
    ...scores.map(({ name, paired, omitted, errors, training, predicted, images: i, pixels }) =>
      row([
        name,
        paired,
        omitted,
        errors,
        predicted,
        i.matched,
        i.unmatched,
        i.alarm,
        i.empty,
        i.unscored,
        ...scoreCells(pixels),
        training,
      ]),
    ),
  ])
}
const pct = (n?: number) => (n === undefined ? '—' : fmt(100 * n, 1) + '%')
const fraction = (n: number, d: number) => (d ? n + ' / ' + d : '—')
export function evaluationTable(run: Run) {
  const scores = evaluateBatch(run)
  if (!scores.length) return ''
  return `<table><thead><tr><th>检测项</th><th>参与核对</th><th>有前景命中</th><th>无前景误报</th><th>精确率</th><th>召回率</th><th>交并比</th></tr></thead><tbody>${scores
    .map(({ name, paired, pixels, images: i, training, errors }) => {
      const { precision, recall, iou } = scorePixels(pixels)
      const skip = [
        training ? '已排除 ' + training + ' 张训练图' : '',
        errors ? errors + ' 份掩膜无效' : '',
        i.unscored ? i.unscored + ' 组无法判断' : '',
        pixels.unknown
          ? comma(pixels.unknown) + ' px 未比较，含前景 ' + comma(pixels.unknownTarget) + ' px'
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
      return `<tr><td>${esc(name)}${skip ? `<small>${skip}</small>` : ''}</td><td>${fraction(paired, run.groups.length)}</td><td>${fraction(i.matched, i.matched + i.unmatched)}</td><td>${fraction(i.alarm, i.empty + i.alarm)}</td><td>${pct(precision)}</td><td>${pct(recall)}</td><td>${pct(iou)}</td></tr>`
    })
    .join('')}</tbody></table>`
}

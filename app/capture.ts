import { clamp } from './model.ts'
import { palettes } from './palette.ts'
import { $, q, all, canvas, input, toast, download, fmt, comma } from './ui.ts'
import { INVALID, seriesContext, limitText, interval, why, states } from './series.ts'
import { lineLabel } from './locale.ts'
import type { Workspace } from './workspace.ts'

function chartCaption() {
  const labels: string[] = []
  for (const id of ['source', 'preset', 'band', 'axisChoice', 'sliceAxis']) {
    const select = $<HTMLSelectElement>(id)
    if (select) labels.push(select.selectedOptions[0].text)
  }
  if ($('coverageMin')) labels.push('低于 ' + input('coverageMin').value + '%')
  if ($('rowNumber'))
    labels.push(
      ($('fromFrame').textContent ?? '') +
        ($<HTMLSelectElement>('axisChoice')?.value === 'column' ? ' 列 ' : ' 行 ') +
        input('rowNumber').value,
    )
  if ($('sliceCenter')) labels.push($('normalName').textContent + ' ' + input('sliceCenter').value)
  if ($('sliceWidth')) labels.push('厚度 ' + input('sliceWidth').value)
  if (!labels.length) labels.push($('plotTools').textContent || '选区')
  return labels.join(' · ').trim()
}

/** Compose only data, scales and active measurements. Never export menus or the local path. */
export async function snapshot(ws: Workspace) {
  const { mode } = ws
  const ready = () =>
    mode === 'cloud'
      ? ws.scene?.loaded &&
        (!ws.grid?.joint || ws.grid.ready) &&
        (!ws.slice?.active || ws.slice.ready || !$('plotError').hidden) &&
        (!ws.measure?.active || ws.measure.ready || !$('plotError').hidden)
      : (ws.ds.kind === 'profile' || ws.grid?.ready) &&
        (!ws.measure?.active || ws.measure.ready || !$('plotError').hidden)
  const start = performance.now()
  do {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    if (ws.signal.aborted || ws.mode !== mode) return
    if (!ready() && (!$('viewError').hidden || ws.grid?.failure)) {
      toast('画面有数据未能读取，无法完整保存')
      return
    }
  } while (!ready() && performance.now() - start < 15000)
  if (!ready()) {
    toast('画面尚未加载完整，请稍后再保存')
    return
  }
  // The graph and software-rendered cloud schedule their own drawing frame.
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  if (ws.signal.aborted || ws.mode !== mode || !ready()) return
  if (mode === 'cloud') ws.scene?.settle()
  const chart = canvas('chart'),
    stage = $('stage'),
    bounds = stage.getBoundingClientRect()
  const graph = !!(ws.measure?.active || ws.slice?.active) && chart.clientHeight > 0
  const w = Math.round(bounds.width || chart.clientWidth),
    h = Math.round(bounds.height)
  const compact = w < 580
  const bar = compact ? 54 : 38
  const caption = ws.ruler.caption || ws.process.caption || ws.surface.caption || ws.sync.caption
  const report = ws.series.print
  const reportHeight = report ? (compact ? 274 : 188) : 0
  const height = h + (graph ? chart.clientHeight + bar : 0) + (caption ? 35 : 0) + reportHeight
  const surface = document.createElement('canvas')
  const ratio = Math.min(clamp(devicePixelRatio, 1, 2), Math.sqrt(24_000_000 / (w * height)))
  surface.width = Math.round(w * ratio)
  surface.height = Math.round(height * ratio)
  const ctx = surface.getContext('2d')!
  ctx.scale(ratio, ratio)
  ctx.fillStyle = '#101920'
  ctx.fillRect(0, 0, w, h)
  const font = '12px "Segoe UI", "Microsoft YaHei", sans-serif'
  ctx.font = font
  ctx.textBaseline = 'middle'
  if (h) {
    for (const c of all<HTMLCanvasElement>('canvas', stage)) {
      const p = c.getBoundingClientRect()
      if (p.width && p.height) {
        ctx.save()
        if (c.id === 'canvasB' && ws.grid) {
          if (ws.grid.mix === 'blend') ctx.globalAlpha = ws.grid.amount
          if (ws.grid.mix === 'wipe') {
            ctx.beginPath()
            ctx.rect(ws.grid.amount * w, 0, w, h)
            ctx.clip()
          }
        }
        ctx.drawImage(c, p.left - bounds.left, p.top - bounds.top, p.width, p.height)
        ctx.restore()
      }
    }
    if ((ws.mode === 'compare' || ws.mode === 'passes') && ws.grid?.mix === 'split') {
      const p = $('panelB').getBoundingClientRect()
      ctx.fillStyle = '#435561'
      if (p.left > bounds.left + 1) ctx.fillRect(p.left - bounds.left - 1, 0, 1, h)
      else ctx.fillRect(0, p.top - bounds.top - 1, w, 1)
    }
    if ((ws.mode === 'compare' || ws.mode === 'passes') && ws.grid?.mix === 'wipe') {
      ctx.fillStyle = '#f7fbf6cc'
      ctx.fillRect(ws.grid.amount * w, 0, 1, h)
    }
    for (const tag of all('.channel,#legend,#cloudStats,#warning', stage)) {
      const p = tag.getBoundingClientRect()
      if (!p.width || !p.height) continue
      const x = p.left - bounds.left,
        y = p.top - bounds.top
      const center = y + p.height / 2
      ctx.fillStyle = '#142029e6'
      ctx.beginPath()
      ctx.roundRect(x, y, p.width, p.height, 6)
      ctx.fill()
      ctx.fillStyle = tag.id === 'warning' ? '#f5dfb0' : '#dce6e8'
      if (tag.id === 'legend') {
        const scale = q('b', tag).getBoundingClientRect(),
          left = scale.left - bounds.left
        const labels = all('span', tag)
        ctx.fillText(labels[0].textContent!, x + 7, center, left - x - 11)
        ctx.textAlign = 'right'
        ctx.fillText(
          labels[1].textContent!,
          x + p.width - 7,
          center,
          x + p.width - left - scale.width - 11,
        )
        ctx.textAlign = 'left'
        const gradient = ctx.createLinearGradient(left, 0, left + scale.width, 0)
        const list = palettes[ws.settings.palette]
        list.forEach((rgb, i) =>
          gradient.addColorStop(i / (list.length - 1), 'rgb(' + rgb.join(',') + ')'),
        )
        ctx.fillStyle = gradient
        ctx.fillRect(left, center - 3, scale.width, 6)
      } else ctx.fillText(tag.textContent!, x + 8, center, p.width - 16)
    }
  }
  if (graph) {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, h, w, height - h)
    ctx.fillStyle = '#254952'
    ctx.fillText(chartCaption(), 14, h + (compact ? 15 : 19), compact ? w - 28 : w * 0.44)
    ctx.textAlign = compact ? 'left' : 'right'
    ctx.fillStyle = '#47646b'
    ctx.fillText(
      $('plotStats').textContent || '',
      compact ? 14 : w - 14,
      h + (compact ? 36 : 19),
      compact ? w - 28 : w * 0.51,
    )
    ctx.drawImage(chart, 0, h + bar, w, chart.clientHeight)
    if (!$('plotError').hidden) {
      ctx.textAlign = 'center'
      ctx.fillStyle = '#906321'
      ctx.fillText($('plotError').textContent!, w / 2, h + bar + chart.clientHeight / 2, w - 24)
    }
  }
  if (report) {
    const { grade: g, spec, line, trend, status } = report
    const i = line - spec.start
    const y = height - reportHeight
    const trendW = compact ? w - 28 : Math.min(360, w * 0.45)
    ctx.textAlign = 'left'
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, y, w, reportHeight)
    ctx.fillStyle = '#dfe6e6'
    ctx.fillRect(0, y, w, 1)
    ctx.drawImage(trend, 14, y + (compact ? 144 : 15), trendW, compact ? 120 : 158)
    const x = compact ? 14 : trendW + 36,
      side = w >= 906
    const right = side ? Math.round((x + w) / 2) : w
    const max = right - x - 14
    const top = y + (compact ? 22 : 32),
      gap = compact ? 23 : 27
    const { rule, field } = g
    const value = i >= 0 && i < g.count && g.state[i] !== INVALID ? fmt(g.values[i], 5) : '—'
    const limits =
      limitText(rule) +
      (g.limited && rule.consecutive > 1 ? '   ·   连续 ' + lineLabel(rule.consecutive) : '')
    const title = [seriesContext(spec.tool, field.name), field.name].filter(Boolean).join(' · ')
    ctx.fillStyle = g.over ? '#ad452d' : g.invalid || g.brief ? '#855611' : '#12665e'
    ctx.font = '600 15px "Segoe UI","Microsoft YaHei",sans-serif'
    ctx.fillText(
      title + ' ' + field.unit + '     ' + g.verdict + '    /    ' + lineLabel(comma(g.count)),
      x,
      top,
      max,
    )
    ctx.font = font
    ctx.fillStyle = '#415a64'
    const rows = [
      (spec.tracking ? '跟踪基准列 ' : '列 ') +
        spec.pins.join('、') +
        '    ·    扫描行 ' +
        spec.start +
        ' – ' +
        (spec.end - 1),
      limits + '   ·   有效率 ≥ ' + rule.minValid + '%',
      '超限 ' +
        lineLabel(comma(g.over)) +
        '    短段 ' +
        lineLabel(comma(g.brief)) +
        '    无法测量 ' +
        lineLabel(comma(g.invalid)),
      '最小 ' + fmt(g.min, 4) + '    均值 ' + fmt(g.mean, 4) + '    最大 ' + fmt(g.max, 4),
      '扫描行 ' + line + '     ' + value + ' ' + field.unit + '     ' + status,
    ]
    rows.forEach((s, j) => ctx.fillText(s, x, top + gap * (j + 1), max))
    if (side) {
      const list = g.events.length ? g.events : g.gaps.length ? g.gaps : g.shorts
      const start = spec.start
      if (list.length) {
        ctx.fillStyle = '#e2e9e8'
        ctx.fillRect(right - 1, y + 18, 1, reportHeight - 36)
        ctx.fillStyle = '#415a64'
        const label = g.events.length ? '超限' : g.gaps.length ? '无法测量' : '短段'
        const at = right + 19
        ctx.fillText(
          label + '区间   ·   ' + comma(list.length) + ' 段' + (list.length > 5 ? '，列出前 5 段' : ''),
          at,
          top,
          w - at - 14,
        )
        list.slice(0, 5).forEach((k, j) => {
          const { end, worst, kind } = interval(report.series, g, k)
          const where = start + k + (end === k + 1 ? '' : ' – ' + (start + end - 1))
          const value =
            kind === INVALID
              ? why(report.series, g.rule, k)
              : states[kind] + '  ' + fmt(g.values[worst], 4)
          const dy = top + gap * (j + 1)
          ctx.textAlign = 'left'
          ctx.fillText(where, at, dy, (w - at - 26) * 0.49)
          ctx.textAlign = 'right'
          ctx.fillText(value, w - 20, dy, (w - at - 26) * 0.48)
        })
        ctx.textAlign = 'left'
      }
    }
  }
  if (caption) {
    ctx.fillStyle = '#eef6f4'
    ctx.fillRect(0, height - 35, w, 35)
    ctx.fillStyle = '#175f56'
    ctx.textAlign = 'left'
    ctx.fillText(caption, 14, height - 17, w - 28)
  }
  surface.toBlob(blob => {
    if (blob) download(blob, ws.baseName + '-' + mode + '.png')
    else toast('图片太大，无法保存')
  })
}

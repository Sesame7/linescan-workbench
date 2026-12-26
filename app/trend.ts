import { clamp, type Dataset, type Scalar } from './model.ts'
import { position, type FrameStats, type Report } from './inspection.ts'
import { $, fmt, q } from './ui.ts'

interface Series {
  name: string
  channel: Scalar
  percent?: boolean
  read: (f: FrameStats) => number | undefined
}
/** A thumbnail trace in the review panel. Position by logical row, not by array
 * index, so a lagged partial frame and reverse scans stay aligned with the strip. */
export function trend(
  ds: Dataset,
  r: Report,
  reverse: boolean,
  line: number,
  visit: (channel: Scalar, line: number) => void,
  choice = 0,
) {
  const host = $('trend')
  if (!host) return
  const choices: Series[] = []
  const size = (f: FrameStats) => r.cols * (f.end - f.start)
  if (ds.defaults.image)
    choices.push(
      { name: '亮度均值', channel: 'image', read: f => f.mean },
      { name: '纹理细节', channel: 'image', read: f => f.detail },
    )
  if (ds.defaults.height)
    choices.push(
      { name: '高度有效率', channel: 'height', percent: true, read: f => (100 * f.valid) / size(f) },
      { name: '筛选后保留', channel: 'height', percent: true, read: f => (100 * f.kept) / size(f) },
      { name: '最大轮廓差', channel: 'height', read: f => f.largestJump },
    )
  host.innerHTML = `<div class="pair"><select id="trendKind" aria-label="帧趋势指标">${choices.map((c, i) => `<option value="${i}">${c.name}</option>`).join('')}</select><output id="trendLabel"></output></div>
  <div id="trendGraph" tabindex="0" role="slider" aria-label="逐帧定位" aria-valuemin="0"></div>`
  const select = $<HTMLSelectElement>('trendKind'),
    plot = $('trendGraph')
  select.selectedIndex = choice
  let positionMarker: (row: number) => void
  function draw() {
    const series = choices[select.selectedIndex]
    const frames = r.frames.filter(f => f.channel === series.channel)
    const values = frames.map(f => (f.status ? undefined : series.read(f)))
    const good = values.filter((v): v is number => Number.isFinite(v))
    const lo = series.percent || !good.length ? 0 : Math.min(...good)
    const hi = series.percent ? 100 : !good.length ? 1 : Math.max(...good)
    const left = (i: number) => Math.round(1000 * (reverse ? 1 - i / r.lines : i / r.lines) * 100) / 100
    const center = (f: FrameStats) => left((f.start + f.end) / 2)
    const y = (v: number) =>
      hi === lo ? 32 : Math.round(100 * (58 - (52 * (v - lo)) / (hi - lo))) / 100
    let path = '',
      pen = false,
      empty = ''
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i],
        value = values[i]
      if (value == null || !Number.isFinite(value)) {
        pen = false
        empty += `M${left(f.start)} 0H${left(f.end)}V64H${left(f.start)}Z`
        continue
      }
      path += (pen ? 'L' : 'M') + center(f) + ' ' + y(value)
      if (!pen && values[i + 1] == null) path += 'h1'
      pen = true
    }
    plot.innerHTML = `<svg aria-hidden="true" viewBox="0 0 1000 64" preserveAspectRatio="none">
      <path d="${empty}" fill="#f9e6da"/>
      <path d="${path}" vector-effect="non-scaling-stroke" fill="none" stroke="#18806f" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="0" y1="1" x2="0" y2="63" stroke="#b86b16" vector-effect="non-scaling-stroke" stroke-width="1.5"/>
      </svg>`
    plot.setAttribute('aria-valuemax', String(frames.length - 1))
    let selected = 0
    function mark(i: number, go = false) {
      selected = clamp(i, 0, frames.length - 1)
      const f = frames[selected],
        n = values[selected]
      const id = position(ds, r, series.channel, f.start).frame
      const text = `帧 ${id} · ${n == null ? '—' : fmt(n, series.percent ? 1 : 3) + (series.percent ? '%' : '')}`
      $('trendLabel').textContent = text
      plot.setAttribute('aria-valuenow', String(selected))
      plot.setAttribute('aria-valuetext', text)
      const cursor = q('line', plot)
      cursor.setAttribute('x1', String(center(f)))
      cursor.setAttribute('x2', String(center(f)))
      if (go) {
        line = Math.floor((f.start + f.end - 1) / 2)
        visit(series.channel, line)
      }
    }
    function index(row: number) {
      let a = 0,
        b = frames.length - 1
      while (a < b) {
        const i = (a + b) >> 1
        if (row < frames[i].end) b = i
        else a = i + 1
      }
      return a
    }
    positionMarker = (row: number) => {
      line = row
      mark(index(row))
    }
    mark(index(line))
    const at = (e: MouseEvent) => {
      const rect = plot.getBoundingClientRect()
      const p = (e.clientX - rect.left) / rect.width
      return index(r.lines * (reverse ? 1 - p : p))
    }
    plot.onpointermove = e => mark(at(e))
    plot.onpointerleave = () => mark(index(line))
    plot.onclick = e => mark(at(e), true)
    plot.onkeydown = e => {
      const d = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
      if (d) mark(selected + (reverse ? -d : d), true)
      else if (e.key === 'Enter' || e.key === ' ') mark(selected, true)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
  }
  select.onchange = draw
  draw()
  return (row: number) => positionMarker(row)
}

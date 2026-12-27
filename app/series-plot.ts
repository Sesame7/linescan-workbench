import { clamp, type Scalar } from './model.ts'
import { setupCanvas, fmt } from './ui.ts'
import { HIGH, LOW, INVALID, contourColumn, type Grade, type Series, type SweepSpec } from './series.ts'
import type { Viewport } from './view.ts'

const good = '#118073',
  over = '#bc4d32',
  muted = '#778a96',
  amber = '#a76d13'
export const tone = (state: number) =>
  state === INVALID ? muted : state === LOW || state === HIGH ? over : state > INVALID ? amber : good

/** Cache the trend independently of the current-line cursor. At low zoom each
 * screen column preserves both extremes and an explicit invalid-data flag. */
export function drawSeries(
  canvas: HTMLCanvasElement,
  g: Grade,
  start: number,
  line: number,
  go: (line: number) => void,
  hover: (line?: number) => void,
) {
  const background = document.createElement('canvas')
  let x0 = 0,
    span = 0,
    current = line,
    top = 0,
    bottom = 0
  let py = (v: number) => v
  const px = (i: number) => x0 + (g.count === 1 ? 0.5 : i / (g.count - 1)) * span
  const lineAt = (x: number) =>
    start + clamp(Math.round(((x - x0) / span) * (g.count - 1)), 0, g.count - 1)
  const cursor = (line: number) => {
    current = line
    const { ctx, ratio } = setupCanvas(canvas)
    ctx.clearRect(0, 0, canvas.width / ratio, canvas.height / ratio)
    ctx.drawImage(background, 0, 0, background.width / ratio, background.height / ratio)
    const i = line - start
    if (i < 0 || i >= g.count) return
    const x = px(i)
    ctx.strokeStyle = '#3d535cb0'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, top)
    ctx.lineTo(x, bottom)
    ctx.stroke()
    if (g.state[i] !== INVALID) {
      ctx.fillStyle = tone(g.state[i])
      ctx.beginPath()
      ctx.arc(x, py(g.values[i]), 4, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'white'
      ctx.lineWidth = 1.6
      ctx.stroke()
    }
  }
  const draw = () => {
    const { ratio, w, h } = setupCanvas(canvas)
    background.width = canvas.width
    background.height = canvas.height
    const ctx = background.getContext('2d')!
    ctx.scale(ratio, ratio)
    const { low, high } = g.rule
    const labels = [g.min, g.max, low, high].filter((v): v is number => v !== null && Number.isFinite(v))
    const lo = labels.length ? Math.min(...labels) : 0,
      hi = labels.length ? Math.max(...labels) : 1
    const range = hi === lo ? Math.abs(lo) * 0.05 || 1 : hi - lo
    const min = lo - range * 0.11,
      max = hi + range * 0.11
    ctx.font = '11px "Segoe UI",sans-serif'
    x0 =
      Math.ceil(Math.max(ctx.measureText(fmt(lo, 4)).width, ctx.measureText(fmt(hi, 4)).width, 18)) + 10
    span = Math.max(1, w - x0 - 7)
    top = 9
    bottom = h - 23
    py = v => bottom - ((v - min) / (max - min)) * (bottom - top)
    ctx.fillStyle = '#f4f8f8'
    ctx.fillRect(x0, top, span, bottom - top)
    if (g.limited) {
      ctx.fillStyle = '#e3f3ef'
      const a = high === null ? top : py(high),
        b = low === null ? bottom : py(low)
      ctx.fillRect(x0, a, span, b - a)
    }
    ctx.fillStyle = '#597078'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'right'
    ctx.fillText(fmt(hi, 4), x0 - 7, py(hi))
    if (hi !== lo) ctx.fillText(fmt(lo, 4), x0 - 7, py(lo))
    ctx.fillText(String(start + g.count - 1), x0 + span, bottom + 15)
    ctx.textAlign = 'left'
    ctx.fillText(String(start), x0, bottom + 15)
    ctx.setLineDash([3, 3])
    for (const v of [low, high])
      if (v !== null) {
        ctx.strokeStyle = '#58988b'
        ctx.beginPath()
        ctx.moveTo(x0, py(v))
        ctx.lineTo(x0 + span, py(v))
        ctx.stroke()
      }
    ctx.setLineDash([])
    let prevX = 0,
      prevY = 0,
      connected = false
    const buckets = Math.min(Math.ceil(span * ratio), g.count)
    for (let b = 0; b < buckets; b++) {
      const a = Math.floor((b * g.count) / buckets),
        z = Math.floor(((b + 1) * g.count) / buckets)
      let minV = Infinity,
        maxV = -Infinity,
        bad = false,
        alarm = false,
        short = false
      for (let i = a; i < z; i++) {
        const st = g.state[i]
        if (st === INVALID) {
          bad = true
          continue
        }
        if (st === LOW || st === HIGH) alarm = true
        if (st > INVALID) short = true
        minV = Math.min(minV, g.values[i])
        maxV = Math.max(maxV, g.values[i])
      }
      const x = px((a + z - 1) / 2),
        width = Math.max(1, span / g.count)
      if (bad || alarm || short) {
        ctx.fillStyle = bad ? '#82929f36' : alarm ? '#ec604128' : '#e0a4432c'
        ctx.fillRect(
          Math.max(x0, x - width / 2),
          top,
          Math.min(width, x0 + span - x + width / 2),
          bottom - top,
        )
        ctx.fillStyle = alarm ? over : bad ? muted : amber
        ctx.fillRect(x - width / 2, bottom - 2, Math.max(1.3, width), 2)
      }
      if (minV === Infinity) {
        connected = false
        continue
      }
      ctx.beginPath()
      ctx.strokeStyle = alarm ? over : short ? amber : good
      ctx.lineWidth = 1.6
      ctx.lineCap = 'round'
      if (connected && !bad) {
        ctx.moveTo(prevX, prevY)
        ctx.lineTo(x, py(g.values[a]))
      }
      ctx.moveTo(x, py(minV))
      ctx.lineTo(x, py(maxV) - 0.1)
      ctx.stroke()
      prevX = x
      prevY = py(g.values[z - 1])
      connected = !bad
    }
    cursor(current)
  }
  const observer = new ResizeObserver(draw)
  observer.observe(canvas)
  draw()
  canvas.onpointermove = e => {
    const i = lineAt(e.offsetX)
    cursor(i)
    hover(i)
  }
  canvas.onpointerleave = () => hover()
  canvas.onclick = e => go(lineAt(e.offsetX))
  canvas.onkeydown = e => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    go(
      clamp(
        e.key === 'Home'
          ? start
          : e.key === 'End'
            ? start + g.count - 1
            : current + (e.key === 'ArrowLeft' ? -1 : 1),
        start,
        start + g.count - 1,
      ),
    )
  }
  return { cursor, close: () => observer.disconnect() }
}

/** Map each range through the viewport, including reversed and transposed scans.
 * The compact screen mask is cached per zoom so pointer motion stays cheap. */
export function seriesOverlay(spec: SweepSpec, g?: Grade, series?: Series) {
  const { start, end } = spec
  const pins = spec.seam && series?.leftEdges ? spec.pins.slice(1, 3) : spec.pins
  const dynamic = !!(series?.offsets || series?.leftEdges || series?.extremeCols)
  let columns: Uint32Array | undefined
  let key = '',
    flags: Uint8Array | undefined
  return (ctx: CanvasRenderingContext2D, v: Viewport, channel: Scalar) => {
    if (channel !== spec.channel) return
    ctx.save()
    const a = v.to(start, 0),
      b = v.to(end, 0)
    const from = v.scan ? a.x : a.y,
      to = v.scan ? b.x : b.y
    const first = Math.min(from, to),
      size = Math.abs(to - from)
    const lo = Math.max(0, Math.floor(first)),
      hi = Math.min(Math.ceil(v.along), Math.ceil(first + size))
    const id = [from, to, lo, hi].join('/')
    if (g && hi > lo && id !== key) {
      key = id
      flags = new Uint8Array(hi - lo)
      columns = dynamic ? new Uint32Array(hi - lo) : undefined
      for (let u = lo; u < hi; u++) {
        const a = (u - from) / (to - from),
          b = (u + 1 - from) / (to - from)
        const low = Math.max(0, Math.floor(Math.min(a, b) * g.count))
        const high = Math.min(g.count, Math.ceil(Math.max(a, b) * g.count))
        if (columns) columns[u - lo] = (low + high - 1) >>> 1
        for (let j = low; j < high; j++) {
          const s = g.state[j]
          if (s === LOW || s === HIGH) {
            flags[u - lo] = 2
            if (columns) columns[u - lo] = j
            break
          }
          if (s === INVALID) flags[u - lo] = 1
        }
      }
    }
    for (let k = 0; k < pins.length; k += 2) {
      const l = Math.min(pins[k], pins[k + 1]),
        h = Math.max(pins[k], pins[k + 1]) + 1
      const c = v.to(0, l),
        across = v.scan ? c.y : c.x,
        thickness = Math.max(1.5, (h - l) * v.scale)
      if (columns && flags && series && hi > lo) {
        const edges = [new Path2D(), new Path2D()]
        let drawing = false
        for (let j = 0; j < columns.length; j++) {
          const i = columns[j],
            dx = series.offsets?.[i] ?? 0
          const x0 = series.leftEdges ? series.leftEdges[i] + 0.5 : l + dx
          const x1 = series.rightEdges ? series.rightEdges[i] + 0.5 : h + dx
          const ok = Number.isFinite(x0) && Number.isFinite(x1)
          const a = ok ? across + (x0 - l) * v.scale : across
          const b = ok ? across + (x1 - l) * v.scale : across + thickness
          const hit =
            flags[j] === 2 && series.extremeCols && g ? contourColumn(series, i, g.field.id) : undefined
          if (hit !== undefined) {
            const u = across + (hit + 0.5 - l) * v.scale
            for (const [width, color] of [
              [Math.max(6, v.scale + 2), '#fff9e5dd'],
              [Math.max(3, v.scale), '#c5391e'],
            ] as const) {
              ctx.fillStyle = color
              if (v.scan) ctx.fillRect(lo + j, u - width / 2, 1, width)
              else ctx.fillRect(u - width / 2, lo + j, width, 1)
            }
          } else if (flags[j]) {
            ctx.fillStyle = flags[j] === 2 ? '#ff693a80' : '#8398ae77'
            if (v.scan) ctx.fillRect(lo + j, a, 1, b - a)
            else ctx.fillRect(a, lo + j, b - a, 1)
          }
          if (ok) {
            const u = lo + j + 0.5
            for (let n = 0; n < 2; n++) {
              const t = n ? b : a,
                x = v.scan ? u : t,
                y = v.scan ? t : u
              if (drawing) edges[n].lineTo(x, y)
              else edges[n].moveTo(x, y)
            }
          }
          drawing = ok
        }
        ctx.setLineDash([])
        for (const path of edges) {
          ctx.strokeStyle = '#12383bbb'
          ctx.lineWidth = 2.8
          ctx.stroke(path)
          ctx.strokeStyle = '#76f9e3'
          ctx.lineWidth = 1.25
          ctx.stroke(path)
        }
        continue
      }
      const rect = (s: number, n: number): [number, number, number, number] =>
        v.scan ? [s, across, n, thickness] : [across, s, thickness, n]
      ctx.setLineDash([5, 3])
      ctx.lineWidth = 2.6
      ctx.strokeStyle = '#19283188'
      ctx.strokeRect(...rect(first, size))
      ctx.lineWidth = 1.25
      ctx.strokeStyle = '#e2fffa'
      ctx.strokeRect(...rect(first, size))
      if (!flags || hi <= lo) continue
      for (let j = 0; j < flags.length; ) {
        const flag = flags[j]
        if (!flag) {
          j++
          continue
        }
        let next = j + 1
        while (next < flags.length && flags[next] === flag) next++
        ctx.fillStyle = flag === 2 ? '#ff693a69' : '#8398ae77'
        ctx.fillRect(...rect(lo + j, next - j))
        j = next
      }
    }
    ctx.restore()
  }
}

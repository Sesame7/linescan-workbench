import { readSection } from './raster.ts'
import type { Engine } from './data.ts'
import { sourceAt, rowsForFrame, message, type Raster, type Section } from './model.ts'
import { measuredAxis, sectionMeasure } from './profile-tools.ts'
import { checkSpec, fieldsFor, profileInfo, type Series, type SweepJob } from './series.ts'
import { edgePair, tracker } from './locate.ts'
import { seamScale, seamProfile } from './seam.ts'
import { jointProfile } from './joint.ts'
import { comparator } from './contour.ts'

/** Evaluate one source row at a time. Buffers are bounded by the width of the
 * measurement and the output length. No tiles, display pitches or cloud samples. */
export async function sweep(
  engine: Engine,
  { spec, settings, scale }: SweepJob,
  progress?: (done: number, total: number) => void,
): Promise<Series> {
  const ds = engine.active
  checkSpec(ds, spec)
  const { tool, channel, start, end } = spec
  const { measured, numeric, name } = profileInfo(ds, channel)
  const fields = fieldsFor(ds, channel, tool, scale)
  if (spec.seam) seamScale(scale, measured)
  const n = end - start
  const left = Math.min(...spec.pins),
    width = Math.max(...spec.pins) - left + 1
  const pins = spec.pins.map(k => k - left)
  const compare = spec.contour && comparator(spec.contour, measured, scale, width)
  const extremeCols = compare
    ? { low: new Int32Array(n).fill(-1), high: new Int32Array(n).fill(-1) }
    : undefined
  const track = spec.tracking && tracker(spec.tracking, width)
  const radius = spec.tracking?.radius ?? 0
  const startCol = Math.max(0, left - radius)
  const span = Math.min(ds.cols, left + width + radius) - startCol
  const trace = () => new Float64Array(n).fill(NaN)
  const offsets = track ? trace() : undefined,
    matches = track ? trace() : undefined
  const outlines = tool === 'edges' || spec.seam || tool === 'groove'
  const leftEdges = outlines ? trace() : undefined,
    rightEdges = outlines ? trace() : undefined
  const section: Section = {
    line: start,
    channel,
    values: new Float64Array(width),
    valid: new Uint8Array(width),
    x: measured ? new Float64Array(width) : undefined,
  }
  const strip: Section = track
    ? {
        line: start,
        channel,
        values: new Float64Array(span),
        valid: new Uint8Array(span),
        x: measured ? new Float64Array(span) : undefined,
      }
    : section
  const coverage = new Float64Array(n),
    failure = new Uint8Array(n)
  const values = fields.map(() => new Float64Array(n).fill(NaN))
  const reasons = ['', '无法可靠测量']
  const reason = (s: string) => {
    const k = reasons.indexOf(s)
    return k >= 0 ? k : reasons.length >= 256 ? 1 : reasons.push(s) - 1
  }
  const { valid } = section
  const percent = (a: number, b: number) => {
    let count = 0
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) count += valid[i]
    return (100 * count) / (Math.abs(a - b) + 1)
  }
  const [a, b, c, d] = pins
  const factor = numeric ? (scale.z ?? 1) : 1
  const band = (i: number) => {
    let min = Infinity,
      max = -Infinity,
      mean = 0,
      m2 = 0,
      count = 0
    for (let k = 0; k < width; k++)
      if (valid[k]) {
        const v = section.values[k] * factor
        min = Math.min(min, v)
        max = Math.max(max, v)
        const delta = v - mean
        mean += delta / ++count
        m2 += delta * (v - mean)
      }
    coverage[i] = (100 * count) / width
    if (!count) {
      failure[i] = reason('无有效点')
      return
    }
    values[0][i] = mean
    values[1][i] = max - min
    values[2][i] = min
    values[3][i] = max
    values[4][i] = Math.sqrt(Math.max(0, m2 / count))
  }
  function evaluate(i: number) {
    if (track) {
      const { offset, score, issue } = track(strip, left - startCol)
      matches![i] = score
      if (issue) {
        failure[i] = reason(issue)
        return
      }
      offsets![i] = offset
      const at = left - startCol + offset
      section.values.set(strip.values.subarray(at, at + width))
      valid.set(strip.valid.subarray(at, at + width))
      if (section.x) section.x.set(strip.x!.subarray(at, at + width))
    }
    if (tool === 'band') return band(i)
    if (tool === 'contour') {
      const origin = left + (offsets?.[i] ?? 0)
      const r = compare!(section, 0, left)
      coverage[i] = (100 * r.count) / width
      values[0][i] = r.peak
      values[1][i] = r.low
      values[2][i] = r.high
      values[3][i] = r.rms
      values[4][i] = r.bias
      extremeCols!.low[i] = origin + r.lowIndex
      extremeCols!.high[i] = origin + r.highIndex
      return
    }
    coverage[i] = spec.seam
      ? Math.min(percent(a, b), percent(b, c), percent(c, d))
      : tool === 'step'
        ? Math.min(percent(a, b), percent(c, d))
        : tool === 'difference'
          ? (valid[a] + valid[b]) * 50
          : percent(a, b)
    if (!coverage[i]) {
      failure[i] = reason('无有效点')
      return
    }
    if (pins.some(k => !valid[k])) {
      failure[i] = reason('测点无效')
      return
    }
    if (tool === 'joint') {
      const origin = left + (offsets?.[i] ?? 0)
      const r = jointProfile(section, pins, spec.seam!, scale, origin)
      values[0][i] = r.width
      values[1][i] = r.flush
      values[2][i] = r.angle
      values[3][i] = r.center
      values[4][i] = r.rms
      leftEdges![i] = r.start + origin
      rightEdges![i] = r.end + origin
      return
    }
    if (tool === 'seam') {
      const origin = left + (offsets?.[i] ?? 0)
      const r = seamProfile(section, pins, spec.seam!, scale, origin)
      values[0][i] = r.height
      values[1][i] = r.width
      values[2][i] = r.area
      values[3][i] = r.dip
      values[4][i] = r.center
      values[5][i] = r.runs
      values[6][i] = r.rms
      leftEdges![i] = r.start + origin
      rightEdges![i] = r.end + origin
      return
    }
    if (tool === 'edges') {
      const pair = edgePair(section, a, b, spec.edges!, left)
      const xf = (measured ? scale.x : scale.column) ?? 1
      values[0][i] = pair.width * xf
      values[1][i] = pair.center * xf
      values[2][i] = pair.centroid * xf
      values[3][i] = pair.first * xf
      values[4][i] = pair.last * xf
      values[5][i] = pair.contrast * factor
      leftEdges![i] = left + pair.left
      rightEdges![i] = left + pair.right
      return
    }
    // Never mix pixel widths with measured X, even if a single interactive
    // profile could be shown using a fallback column axis.
    const folded =
      measured && (tool === 'groove' || tool === 'extrema') && !measuredAxis(tool, section, pins)
    if (folded && tool === 'groove') {
      failure[i] = reason('X 坐标不单调')
      return
    }
    const result = sectionMeasure(tool, section, pins, scale, name, numeric, settings.step, false)
    if (tool === 'groove') {
      const [a, b] = result.guides.dots
      const origin = left + (offsets?.[i] ?? 0)
      leftEdges![i] = origin + a.x
      rightEdges![i] = origin + b.x
    }
    for (let k = 0; k < fields.length; k++) {
      if (folded && fields[k].id === 'spacing') continue
      if (
        k > 0 &&
        (tool === 'arc' || tool === 'profileLine') &&
        result.readings.find(v => v.name === '有效点')!.value <= (tool === 'arc' ? 3 : 2)
      )
        continue
      if (result.readings[k].unit === fields[k].unit) values[k][i] = result.readings[k].value
    }
  }
  progress?.(0, n)
  let last = performance.now()
  const pause = async (done: number) => {
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    progress?.(done, n)
    last = performance.now()
  }
  let line = start
  while (line < end) {
    const { frame, row } = sourceAt(ds, line, channel === 'height' ? settings.offset : 0)
    const stop = Math.min(end, line + rowsForFrame(ds, frame) - row)
    let r: Raster | undefined,
      x: Raster | undefined,
      error = ''
    try {
      r = await engine.layer(frame, channel)
      if (!r) error = '缺帧'
      else if (channel === 'height' && ds.paired) {
        x = await engine.layer(frame, 'x')
        if (!x) error = '缺少 X'
      } else if (measured && !r.axis) error = '缺少 X'
    } catch {
      error = '读取失败'
    }
    if (!r || error) {
      failure.fill(reason(error), line - start, stop - start)
      line = stop
    } else {
      for (let k = row; line < stop; k++, line++) {
        section.line = line
        readSection(ds, settings, r, x, k, startCol, strip)
        const i = line - start
        try {
          evaluate(i)
        } catch (e) {
          failure[i] = reason(message(e))
        }
        if (performance.now() - last > 36) await pause(i + 1)
      }
    }
    if (performance.now() - last > 36) await pause(line - start)
  }
  progress?.(n, n)
  return {
    spec,
    fields,
    values,
    coverage,
    failure,
    reasons,
    offsets,
    matches,
    leftEdges,
    rightEdges,
    extremeCols,
  }
}

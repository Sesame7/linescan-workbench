import { check, clamp, recordAt, version } from './model.ts'
import { Engine } from './data.ts'
import { auditSimulation, measureCapture } from './simulation-audit.ts'
import { original, sourceMap } from './cut.ts'
import { simulationChecks, validateScenario, type Disturbance, type Scenario } from './scenario.ts'
import { lineSchema, streamSizeLimit, type LineHeader, type SensorRow } from './line-stream.ts'
import { pack } from './pack.ts'
import { readWindow, pace, type Progress } from './window.ts'

function records() {
  const parts: Blob[] = []
  let buffer = '',
    size = 0
  const flush = () => {
    if (!buffer) return
    // All fields are numeric or fixed ASCII protocol identifiers.
    size += buffer.length
    check(size <= streamSizeLimit, '模拟记录过大，请缩小范围')
    parts.push(new Blob([buffer]))
    buffer = ''
  }
  return {
    write(value: unknown) {
      const line = JSON.stringify(value)
      check(line.length <= 2 * 1024 * 1024, '单行记录超过 2 MiB')
      buffer += line + '\n'
      if (buffer.length >= 256 * 1024) flush()
    },
    finish() {
      flush()
      return new Blob(parts, { type: 'application/x-ndjson' })
    },
  }
}
function noiseAt(seed: number, x: number, row: number) {
  let a = seed ^ Math.imul(x + 33, 0x1b873593) ^ Math.imul(row + 5, 0x85ebca6b)
  a = Math.imul(a ^ (a >>> 16), 0x7feb352d)
  a = Math.imul(a ^ (a >>> 15), 0x846ca68b)
  return ((a ^ (a >>> 16)) >>> 0) / 2147483648 - 1
}
// A box filter along the original sensor row. Its support may cross the
// exposed region. Only valid samples inside that region can change.
function blur(data: NonNullable<SensorRow['image']>, radius: number, from: number, to: number) {
  const line = data.slice()
  let n = 0,
    sum = 0
  function adjust(i: number, dir: number) {
    const v = line[i]
    if (v == null) return
    sum += v * dir
    n += dir
  }
  for (let i = from - radius; i < from + radius; i++) adjust(i, 1)
  for (let i = from; i < to; i++) {
    adjust(i + radius, 1)
    if (line[i] !== null && n) data[i] = Math.round(sum / n)
    adjust(i - radius, -1)
  }
}
function disturb(row: SensorRow, e: Disturbance, white: number, seed: number) {
  const { left, right, kind } = e
  if (left === undefined || right === undefined) return
  const v = e.amount!
  if (kind === 'blur') return blur(row.image!, v, left, right)
  for (let x = left; x < right; x++) {
    if (kind === 'gain') {
      const a = row.image![x]
      if (a !== null) row.image![x] = Math.round(clamp(a * v, 0, white))
      continue
    }
    const z = row.height![x]
    if (z === null) continue
    if (kind === 'echo') {
      row.height![x] = null
      if (row.x) row.x[x] = null
    } else row.height![x] = z + (kind === 'noise' ? noiseAt(seed, x, row.seq) * v : v)
  }
}
const changed = (a: SensorRow['image'], b: SensorRow['image']) => {
  if (!a) return 0
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b?.[i]) n++
  return n
}
function schedule(e: Disturbance, i: number, pulses: number) {
  // The paired increments are +a, then -a. An odd interval keeps the
  // nominal step at its centre. Position and phase rejoin at the end.
  const extra = e.kind === 'speed' ? Math.min(i - e.start + 1, e.end - i - 1) * e.amount! : 0
  const position = i * pulses + extra
  return {
    encoder: e.kind === 'pulse' ? (e.start - 1) * pulses : position,
    input: e.kind === 'hold' ? e.start - 1 : Math.round(position / pulses),
    position,
  }
}
export async function simulateFiles(engine: Engine, job: Scenario, progress?: Progress) {
  const ds = engine.active
  const scenario = validateScenario(ds, job)
  const { box, seed, periodUs, pulses, events } = scenario
  const settings = { ...ds.defaults, ...scenario.settings }
  const w = box.right - box.left,
    h = box.bottom - box.top
  const tick = pace(progress)
  await tick(0, true)
  const gray = ds.defaults.image
    ? await readWindow(engine, box, 'image', settings, { limit: Infinity, tick, to: 0.18 })
    : undefined
  const depth = ds.defaults.height
    ? await readWindow(engine, box, 'height', settings, {
        coordinates: true,
        limit: Infinity,
        tick,
        from: 0.18,
        to: 0.36,
      })
    : undefined
  check((gray?.valid ?? 0) + (depth?.valid ?? 0) > 0, '选区内没有有效采样')
  let white = ds.imageWhite && ds.imageWhite > 255 ? 65535 : 255
  let rounded = 0
  if (gray)
    for (let i = 0; i < gray.data.length; i++) {
      const value = gray.data[i]
      if (!Number.isFinite(value)) continue
      check(value >= 0 && value <= 65535, '模拟灰度需要 0 到 65535 范围内的数值')
      if (value > 255) white = 65535
      const tone = Math.round(value)
      if (value !== tone) rounded++
      gray.data[i] = tone
    }
  const header: LineHeader = {
    schema: lineSchema,
    first: box.top,
    columns: w,
    image: gray ? (white === 255 ? 8 : 16) : undefined,
    height: depth ? true : undefined,
    x: depth?.x ? true : undefined,
    timestamp_us: true,
    encoder: true,
  }
  const control = records(),
    faults = records(),
    trace = records()
  control.write({ ...header, simulated: { role: 'control', periodUs, pulses } })
  faults.write({ ...header, simulated: { role: 'faults', periodUs, pulses } })
  const stats = events.map(e => ({
    kind: e.kind,
    omitted: 0,
    resampled: 0,
    changed_image: 0,
    changed_height: 0,
    changed_x: 0,
  }))
  function samples(data: Float64Array | undefined, row: number) {
    if (!data) return
    const out: (number | null)[] = []
    for (let i = row * w, end = i + w; i < end; i++) {
      const v = data[i]
      if (Number.isFinite(v)) {
        check(Math.abs(v) <= 1e100, '采集数值超出模拟范围')
        out.push(v)
      } else out.push(null)
    }
    return out
  }
  const row = (i: number, source: number, encoder: number, delay: number): SensorRow => ({
    seq: box.top + i,
    timestamp_us: i * periodUs + delay,
    encoder,
    image: samples(gray?.data, source),
    height: samples(depth?.data, source),
    x: samples(depth?.x, source),
  })
  const reference = (line: number, isDepth = false) => {
    if (ds.cut) return original(ds.cut, line + (isDepth ? settings.offset : 0), isDepth)
    return recordAt(ds, line, isDepth ? settings.offset : 0)
  }
  let j = 0,
    delay = 0
  for (let i = 0; i < h; i++) {
    if (i % 32 === 0) await tick(0.36 + (0.27 * i) / h)
    while (j < events.length && i >= events[j].end) j++
    const e = j < events.length && i >= events[j].start ? events[j] : undefined
    const ref = row(i, i, i * pulses, 0)
    control.write(ref)
    const { input, encoder, position } = e
      ? schedule(e, i, pulses)
      : { input: i, encoder: i * pulses, position: i * pulses }
    if (e?.kind === 'delay') delay += e.amount!
    const omitted = e?.kind === 'drop'
    const seq = box.top + i
    if (!omitted) {
      const actual = e
        ? row(i, input, encoder, delay)
        : delay
          ? { ...ref, timestamp_us: i * periodUs + delay }
          : ref
      if (e) {
        disturb(actual, e, white, seed)
        if (input !== i) stats[j].resampled++
        stats[j].changed_image += changed(ref.image, actual.image)
        stats[j].changed_height += changed(ref.height, actual.height)
        stats[j].changed_x += changed(ref.x, actual.x)
      }
      faults.write(actual)
    } else stats[j].omitted++
    const line = box.top + input
    trace.write({
      row: i,
      seq,
      event: e ? j : null,
      omitted,
      source_line: omitted ? null : line,
      source_seq: !omitted && ds.recording ? line + ds.recording.first : undefined,
      image: !omitted && gray ? reference(line) : undefined,
      height: !omitted && depth ? reference(line, true) : undefined,
      position_pulses: position,
      encoder: omitted ? null : encoder,
      timestamp_us: omitted ? null : i * periodUs + delay,
    })
  }
  control.write({ end: box.bottom - 1 })
  faults.write({ end: box.bottom - 1 })
  const truth = {
    version,
    synthetic: true,
    width: w,
    lines: h,
    source_box: box,
    source_offset: settings.offset,
    source_column: sourceMap(ds, box, settings.offset).box.left,
    valid_image: gray?.valid,
    rounded_image: gray ? rounded : undefined,
    valid_height: depth?.valid,
    nominal: { period_us: periodUs, pulses },
    events: stats,
  }
  const json = (value: unknown) =>
    new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' })
  const files: [string, Blob][] = [
    ['01-control.lsw.jsonl', control.finish()],
    ['02-faults.lsw.jsonl', faults.finish()],
    ['scenario.lsw-sim.json', json(scenario)],
    ['truth.json', json(truth)],
    ['trace.jsonl', trace.finish()],
  ]
  // Build a fresh recipe against the actual recording layout. Do not reuse
  // source offsets, filtering or intrinsics on the converted channels.
  const replay = new Engine()
  await tick(0.64, true)
  await replay.index(files.slice(0, 2).map(([path, blob]) => ({ path, file: new File([blob], path) })))
  const target = await replay.open({ id: 0 })
  const checks = simulationChecks(target)
  const action = checks.tasks[0].plan.action
  if (action.kind === 'timing') {
    await tick(0.68, true)
    const before = await measureCapture(replay, action.spec, progress, 0.68, 0.8)
    await tick(0.8, true)
    await replay.open({ id: 1 })
    await tick(0.86, true)
    const after = await measureCapture(replay, action.spec, progress, 0.86, 0.99)
    files.push(['verification.json', json(auditSimulation(events, before, after))])
  }
  files.push(['checks.lsw.json', json(checks)])
  await tick(1, true)
  return { files, truth }
}
export async function simulation(engine: Engine, job: Scenario, progress?: Progress) {
  const { files } = await simulateFiles(engine, job, (n, total) =>
    progress?.(Math.floor((65 * n) / total), 100),
  )
  return pack(files, (n, total) => progress?.(65 + Math.floor((35 * n) / total), 100))
}

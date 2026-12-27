import { inspectScan, type Cause, type Report } from './inspection.ts'
import { inspectTiming, type Timing, type TimingSpec } from './timing.ts'
import type { Disturbance } from './scenario.ts'
import type { Engine } from './data.ts'
import type { Progress } from './window.ts'

export async function measureCapture(
  engine: Engine,
  spec: TimingSpec,
  progress: Progress | undefined,
  from: number,
  to: number,
) {
  const midway = (from + to) / 2
  const timing = await inspectTiming(engine, { spec, bytes: 0 }, (n, total) =>
    progress?.(Math.floor((from + ((midway - from) * n) / total) * 100), 100),
  )
  const quality = await inspectScan(engine, engine.active.defaults, undefined, (n, total) =>
    progress?.(Math.floor((midway + ((to - midway) * n) / total) * 100), 100),
  )
  return { timing, quality }
}
interface Capture {
  timing: Timing
  quality: Report
}
// A line may be flagged in both channels. Count it once. The checker is
// independent of the injected mask and also runs on the control recording.
function marked(e: Disturbance, { timing, quality }: Capture) {
  const rows = new Uint8Array(e.end - e.start)
  const mark = (first: number, end: number) => {
    if (end > e.start && first < e.end)
      rows.fill(1, Math.max(0, first - e.start), Math.min(rows.length, end - e.start))
  }
  if (['pulse', 'speed', 'delay'].includes(e.kind)) {
    if (timing.omitted) return null
    for (const i of timing.issues) mark(i.start, i.end + 1)
  } else {
    if (quality.omitted) return null
    const match: Cause[] =
      e.kind === 'hold'
        ? ['repeated']
        : e.kind === 'gain'
          ? ['bright', 'dark']
          : e.kind === 'blur'
            ? ['soft']
            : e.kind === 'echo'
              ? ['empty', 'low']
              : ['missingLine']
    for (const f of quality.findings)
      if (match.includes(f.kind) && (e.kind !== 'echo' || f.channel === 'height')) mark(f.start, f.end)
  }
  return rows
}
function compare(e: Disturbance, before: Capture, after: Capture) {
  const { start, end, kind } = e
  const interval = { kind, start, end }
  // Acquisition quality has no general rule for signed relief or noise.
  // Do not give it credit for changes in the generated source values.
  if (kind === 'noise' || kind === 'relief') return { ...interval, status: 'no_rule' }
  const a = marked(e, before),
    b = marked(e, after)
  if (!a || !b) return { ...interval, status: 'incomplete' }
  let control = 0,
    faults = 0,
    added = 0
  for (let i = 0; i < a.length; i++) {
    control += a[i]
    faults += b[i]
    if (b[i] && !a[i]) added++
  }
  return { ...interval, status: 'checked', control, faults, added }
}
const counts = ({ timing, quality }: Capture) => ({
  timing_bad: timing.bad,
  timing_missing: timing.missing,
  timing_omitted: timing.omitted,
  quality_intervals: quality.counts,
  quality_omitted: quality.omitted,
})
export function auditSimulation(events: Disturbance[], before: Capture, after: Capture) {
  return {
    schema: 'linescan-workbench/simulation-checks-1',
    control: counts(before),
    faults: counts(after),
    events: events.map(e => compare(e, before, after)),
  }
}

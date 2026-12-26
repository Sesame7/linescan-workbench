import { zipSync } from 'fflate'
import { Engine } from '../app/data.ts'
import { check, clamp, version } from '../app/model.ts'
import { defaultAlignment } from '../app/alignment.ts'
import { defaultTiming } from '../app/timing.ts'
import { standard } from '../app/inspection.ts'
import { makePlan } from '../app/plan.ts'
import { suiteOf, toJSON } from '../app/suite.ts'

const width = 160,
  rows = 384,
  lines = rows * 8
function grain(x, y) {
  let v = Math.imul(77 + x, 0x45d9f3b) ^ Math.imul(y + 101, 0x119de1f3)
  v = Math.imul(v ^ (v >>> 16), 0x45d9f3b)
  return (v >>> 24) / 255 - 0.5
}
/** One physical scene sampled twice. Offset is added to the logical line to
 * find its matching height row. Noise and gain are independent per sensor. */
export function capture(lag = 23, fault = false) {
  check(Number.isSafeInteger(lag) && Math.abs(lag) <= 256, '模拟偏移应在 ±256 行内')
  const files = []
  const prefix = fault ? '02-disrupted' : '01-reference'
  const include = (path, parts) => files.push({ path, file: new File(parts, path) })
  const positions = new Int32Array(lines)
  let clock = 'line,timestamp_us,encoder\r\n',
    us = 0,
    count = 0
  for (let y = 0; y < lines; y++) {
    if (y) {
      us += 200 + ((y % 5) - 2) + (fault && y === 384 ? 600 : 0)
      count += fault
        ? y === 522
          ? 0
          : y === 523
            ? 10
            : y === 815
              ? -5
              : y >= 1000 && y < 1050
                ? 8
                : 5
        : 5
    }
    positions[y] = count
    if (!fault || y < 1950 || y > 1952) clock += y + ',' + us + ',' + count + '\r\n'
  }
  include(prefix + '.timing.csv', [clock])
  const physical = line =>
    line < 0 ? line : line >= lines ? positions[lines - 1] / 5 + line - lines + 1 : positions[line] / 5
  function reflect(x, line, depth) {
    const y = physical(line)
    const j = Math.floor(y / 39)
    const r = 10 + 5 * grain(4, j),
      cx = 79 + 91 * grain(17, j),
      cy = j * 39 + 19 + 7 * grain(31, j)
    const bump = clamp((r - Math.hypot(x - cx, y - cy)) * 0.6, 0, 1)
    const groove = clamp((4 - Math.abs(x - 83 - 4 * Math.sin(y / 47))) * 0.7, 0, 1)
    const dent = fault && line >= 2240 && line < 2260 && x >= 31 && x < 45
    const edge = x < 16 || x >= 144
    const seed = grain(x + (depth ? 35 : 0), line)
    if (!depth) {
      if (fault && line >= 1180 && line < 1210) return 255
      return Math.round(
        clamp((edge ? 22 : 163 + 50 * bump - 69 * groove - (dent ? 60 : 0)) + seed * 12, 0, 255),
      )
    }
    if (fault && line >= 1350 && line < 1365) return NaN
    if (fault && line >= 1660 && line < 1690 && seed > 0.33) return NaN
    return (
      Math.round(
        50 *
          ((edge ? 13 : 80 - 19 * bump - 21 * groove - (dent ? 9 : 0)) +
            seed * (fault && line >= 2470 && line < 2500 ? 6 : 0.15)),
      ) / 50
    )
  }
  for (let start = 0; start < lines; start += rows) {
    const stem = prefix + '_' + String(1 + start / rows).padStart(3, '0')
    const gray = new Uint8Array(width * rows)
    const z = new DataView(new ArrayBuffer(width * rows * 4))
    for (let i = 0; i < rows; i++) {
      const line = start + i
      const source = line - lag - (fault && line >= lines / 2 + lag ? 6 : 0)
      for (let x = 0; x < width; x++) {
        gray[i * width + x] = reflect(x, line, false)
        z.setFloat32(4 * ((rows - i - 1) * width + x), reflect(x, source, true), true)
      }
    }
    include(stem + '_gray.pgm', [`P5\n${width} ${rows}\n255\n`, gray])
    include(stem + '_height.pfm', [`Pf\n${width} ${rows}\n-1.0\n`, z])
  }
  return files
}
export async function simulate(lag = 23) {
  const files = [...capture(lag, false), ...capture(lag, true)]
  const engine = new Engine()
  await engine.index(files)
  const ds = await engine.open({ id: 0 })
  const calibration = { column: 0.1, pitch: 0.1, z: 0.1 }
  // Inspect every transmitted frame in source order. A nonzero comparison
  // offset deliberately leaves an unpaired end, not a lost camera frame.
  const task = (name, action) => ({
    name,
    plan: makePlan(
      ds,
      { ...ds.defaults, offset: action.kind === 'alignment' ? lag : 0 },
      calibration,
      action,
    ),
  })
  const suite = suiteOf('模拟调试', [
    task('通道同步', {
      kind: 'alignment',
      spec: { ...defaultAlignment(ds), windows: 4, center: 0, radius: 320, tolerance: 1 },
    }),
    task('编码器与周期', {
      kind: 'timing',
      spec: { ...defaultTiming(), interval: 200, pulses: 5, scale: 0.02, direction: 1, require: 'both' },
    }),
    task('采集质量', { kind: 'inspection', criteria: standard }),
  ])
  const truth = {
    version,
    synthetic: true,
    width,
    lines,
    rows,
    units: calibration,
    nominal: { lag, period_us: 200, pulses: 5, mm_per_pulse: 0.02 },
    note: 'Half-open intervals in logical sensor order. The second scan changes offset half-way through.',
    disrupted: {
      lag: [lag, lag + 6],
      height_switch_row: lines / 2 + lag,
      clock_delay: 384,
      pulse_hold: 522,
      pulse_recover: 523,
      pulse_reverse: 815,
      velocity_change: [1000, 1050],
      missing_log: [1950, 1953],
      overexposed: [1180, 1210],
      height_gap: [1350, 1365],
      partial_loss: [1660, 1690],
      roughness: [2470, 2500],
      dent: { cols: [31, 45], lines: [2240, 2260], height_delta: -9 },
    },
  }
  const data = {}
  for (const { path, file } of files) data[path] = new Uint8Array(await file.arrayBuffer())
  return {
    'acquisition.zip': zipSync(data, { level: 5, mtime: new Date(2020, 0, 1) }),
    'commission.lsw.json': toJSON(suite),
    'truth.json': toJSON(truth),
  }
}

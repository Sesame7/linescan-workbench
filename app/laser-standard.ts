import { check } from './model.ts'
import type { Engine } from './data.ts'
import { checkedLaser, laserLayout, reasons, traceLaser, type LaserJob } from './laser.ts'
import {
  axisMap,
  checkedCalibration,
  knownHeight,
  makeAxis,
  maxStations,
  minSpan,
  type LaserCalibration,
} from './laser-axis.ts'
import { median, type Progress } from './window.ts'
import { compatible, layout } from './source-layout.ts'
import { csvBlob, row } from './csv.ts'

interface Standard {
  id: number
  frame: number | null
  z: number
}
export interface StandardJob extends LaserJob {
  low: Standard
  high: Standard
  verify?: Standard
  saturation: number
}

async function observe(e: Engine, job: StandardJob, q: Standard, progress?: Progress) {
  const ds = e.active
  const ref =
    ds.id === q.id
      ? e
      : await e.select({
          id: q.id,
          raw: ds.raw,
          mode: ds.textMode,
          interpret: ds.canReinterpret ? 'image' : undefined,
        })
  const a = ref.active
  compatible(layout(ds), a, '标准件')
  check(
    a.linearGray && !a.cut && a.rows === ds.rows && a.imageWhite === ds.imageWhite,
    '标准件图像的行数、满量程或灰度格式不一致',
  )
  const spec = { ...job.spec, frame: q.frame }
  const r = await traceLaser(ref, { settings: a.defaults, spec }, progress, true)
  const n = r.frames.length,
    w = laserLayout(a, spec).count
  const centers = new Float64Array(w).fill(NaN)
  const valid = new Uint32Array(w),
    failure: string[] = []
  const buf = new Float64Array(n),
    freq = new Uint32Array(reasons.length)
  for (let i = 0; i < w; i++) {
    let used = 0
    freq.fill(0)
    for (let j = i; j < r.total; j += w) {
      const code = r.flags[j] || (r.peaks[j] >= job.saturation * (1 - 1e-12) ? 8 : 0)
      if (code) freq[code]++
      else buf[used++] = r.positions[j]
    }
    valid[i] = used
    // Require support from more than half the requested frames, including gaps.
    if (used * 2 > n) centers[i] = median(buf, used)
    else failure[i] = reasons[freq.indexOf(Math.max(...freq))]
  }
  return { centers, valid, failure, frames: n }
}

/** A two-height local linear model, independently solved per camera station.
 * The optional third height never selects columns or changes the coefficients. */
export async function fitLaser(e: Engine, job: StandardJob, progress?: Progress) {
  const ds = e.active
  check(ds.linearGray && !ds.cut, '两平面标定需要原始正向单通道灰度帧')
  const { low, high, verify, saturation } = job
  check(
    Number.isFinite(saturation) && saturation > 0 && saturation <= (ds.imageWhite ?? Infinity),
    '请确认相机饱和值',
  )
  const list = verify ? [low, high, verify] : [low, high]
  list.forEach((q, i) => {
    check(
      q && knownHeight(q.z) && Number.isSafeInteger(q.id) && q.id >= 0 && e.groups[q.id],
      '请选择标准件并填写已知高度',
    )
    for (const p of list.slice(0, i))
      check(
        q.id !== p.id || (q.frame !== null && p.frame !== null && q.frame !== p.frame),
        '标定与核验不能重复使用同一帧',
      )
  })
  check(high.z - low.z >= 1e-9, '高位应大于低位')
  if (verify) check(low.z < verify.z && verify.z < high.z, '核验高度应在两平面之间')
  const spec = checkedLaser(ds, {
    ...job.spec,
    zero: 0,
    depth: null,
    calibration: undefined,
    extend: undefined,
  })
  const { count: w, start } = laserLayout(ds, spec)
  check(w <= maxStations, '标定范围不能超过 ' + maxStations + ' 个采样位置')
  const read = (i: number) =>
    observe(e, { ...job, spec }, list[i], (n, t) => progress?.(i + n / t, list.length))
  const lo = await read(0),
    hi = await read(1)
  const pairs = new Float64Array(2 * w).fill(NaN),
    errors: string[] = []
  let vote = 0
  for (let i = 0; i < w; i++) {
    const d = hi.centers[i] - lo.centers[i]
    if (Math.abs(d) >= minSpan) vote += Math.sign(d)
  }
  check(vote !== 0, '两平面方向不明确或光条间距小于 ' + minSpan + ' px')
  const sign = vote > 0 ? 1 : -1
  for (let i = 0; i < w; i++) {
    const p = lo.centers[i],
      q = hi.centers[i]
    if (lo.failure[i]) errors[i] = '低位' + lo.failure[i]
    else if (hi.failure[i]) errors[i] = '高位' + hi.failure[i]
    else if (Math.abs(q - p) < minSpan) errors[i] = '间隔过小'
    else if ((q - p) * sign < 0) errors[i] = '方向相反'
    else {
      pairs[2 * i] = p
      pairs[2 * i + 1] = q
    }
  }
  const axis = makeAxis(low.z, high.z, sign, pairs)
  const map = axisMap(axis)
  const enough = (n: number) => n >= 3 && 100 * n >= spec.minValid * w
  check(enough(map.valid), '两平面有效位置不足（' + map.valid + ' / ' + w + '）')
  const { roi, vertical, level, minWidth, maxWidth } = spec
  const calibration: LaserCalibration = {
    format: 'laser-planes-1',
    axis,
    cols: ds.cols,
    rows: ds.rows,
    white: ds.imageWhite ?? null,
    saturation,
    roi,
    vertical,
    level,
    minWidth,
    maxWidth,
    valid: map.valid,
  }
  const test = verify ? await read(2) : undefined
  const csv = [
    row([
      vertical ? 'camera_row' : 'camera_column',
      'status',
      'low_mm',
      'high_mm',
      'low_px',
      'high_px',
      'low_valid',
      'low_frames',
      'high_valid',
      'high_frames',
      'gain_mm_per_px',
      'zero_px',
      ...(verify
        ? [
            'check_mm',
            'check_valid',
            'check_frames',
            'check_px',
            'measured_mm',
            'error_mm',
            'check_status',
          ]
        : []),
    ]),
  ]
  let minGain = Infinity,
    maxGain = -Infinity,
    n = 0,
    sum = 0,
    square = 0,
    max = 0
  for (let i = 0; i < w; i++) {
    const gain = map.gain(i)
    if (Number.isFinite(gain)) {
      minGain = Math.min(gain, minGain)
      maxGain = Math.max(gain, maxGain)
    }
    const p = test?.centers[i] ?? NaN
    const z = map.height(i, p),
      err = z - (verify?.z ?? NaN)
    // Include even failed span checks in the independent error statistics.
    if (Number.isFinite(err)) {
      n++
      sum += err
      square += err * err
      max = Math.max(max, Math.abs(err))
    }
    csv.push(
      row([
        start + i,
        errors[i] ?? '有效',
        low.z,
        high.z,
        lo.centers[i],
        hi.centers[i],
        lo.valid[i],
        lo.frames,
        hi.valid[i],
        hi.frames,
        gain,
        map.position(i, 0),
        ...(test
          ? [
              verify!.z,
              test.valid[i],
              test.frames,
              p,
              z,
              err,
              test.failure[i] ?? (errors[i] ? '无标定' : map.contains(i, p) ? '有效' : '超标定范围'),
            ]
          : []),
      ]),
    )
  }
  if (verify) {
    check(enough(n), '核验有效位置不足（' + n + ' / ' + w + '）')
    calibration.verification = { z: verify.z, valid: n, bias: sum / n, rms: Math.sqrt(square / n), max }
  }
  return { calibration: checkedCalibration(ds, spec, calibration), csv: csvBlob(csv), minGain, maxGain }
}
export type StandardResult = Awaited<ReturnType<typeof fitLaser>>

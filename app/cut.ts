import { check, rejection, shape, type Bounds, type Raster, type Dataset } from './model.ts'
import { checkedScale, checkedSettings, type Scale, type Settings } from './scale.ts'
import type { Channel, Entry, Slot } from './catalog.ts'
import type { Source } from './zip.ts'
import { npy } from './numeric.ts'
import { axisMap, checkedAxis, type LaserAxis } from './laser-axis.ts'
import { motionMap, motionSettings, motionLimit, samplingError, type Motion } from './motion.ts'

export const cutName = 'linescan_workbench_v1.npy'
export const cutLimit = 160 * 1024 * 1024
export const clocks = ['clock', 'counter', 'encoder'] as const
export interface Cut {
  motion?: Motion
  laser?: { vertical: boolean; zero: number; sign: number; axis?: LaserAxis; extend?: true }
  flat?: { target: number; saturation: number | null }
  box: Bounds
  first: number
  rows: number
  lag: number
  flippedX: boolean
  settings: Settings
  scale: Scale
}
/** Reopened arrays have local zero-based coordinates. Keep a separate mapping so
 * that recropping does not apply the acquisition offset a second time. */
export function sourceMap(ds: Dataset, box: Bounds, offset: number) {
  const s = ds.cut,
    dx = s?.box.left ?? 0,
    dy = s?.box.top ?? 0
  return {
    box: { left: dx + box.left, right: dx + box.right, top: dy + box.top, bottom: dy + box.bottom },
    first: s?.first ?? ds.first,
    rows: s?.rows ?? ds.streamLines ?? ds.rows,
    lag: (s?.lag ?? 0) + offset,
    flippedX: s?.flippedX ?? (!!ds.presets && ds.paired),
  }
}
export function original(
  s: Pick<Cut, 'first' | 'rows' | 'lag' | 'box' | 'motion'>,
  line: number,
  depth = false,
) {
  const y = (s.motion ? s.motion.line[line] : s.box.top + line) + (depth ? s.lag : 0)
  const index = Math.floor(y / s.rows)
  return { frame: s.first + index, row: y - index * s.rows }
}

/** Only the small manifest is read when indexing. Channel arrays stay lazy and
 * use the same CRC and size checks as other files in the viewer. */
export async function cutEntry(name: string, path: string, files: Source[]): Promise<Entry> {
  const byName = new Map(files.map(f => [f.path, f]))
  const size = files.reduce((n, f) => n + f.size, 0)
  const issue = '原值包的字段或尺寸无效'
  const meta = byName.get(cutName)
  check(
    meta &&
      meta.size <= 512 * 1024 &&
      size <= cutLimit &&
      files.length === byName.size &&
      files.length <= 24,
    issue,
  )
  const text = npy(await meta.read()).data
  check(text instanceof Uint8Array, issue)
  let data
  try {
    data = JSON.parse(new TextDecoder().decode(text))
  } catch {
    throw new Error(issue)
  }
  const flat = data?.schema === 'linescan-workbench/cut-2'
  const mapped = data?.schema === 'linescan-workbench/cut-6'
  const resampled = data?.schema === 'linescan-workbench/cut-5'
  const planes = data?.schema === 'linescan-workbench/cut-4'
  const laser = planes || data?.schema === 'linescan-workbench/cut-3'
  check(planes || meta.size <= 65536, issue)
  check(
    (mapped || resampled || laser || flat || data?.schema === 'linescan-workbench/cut-1') && data.box,
    issue,
  )
  check(resampled === (data.motion !== undefined), issue)
  check(data.clockUs === undefined || data.clockUs === true, issue)
  const microseconds = data.clockUs === true
  const {
    first,
    rows,
    lag,
    flippedX,
    box: { top, bottom, left, right },
    inverted,
    alphaMax,
    white,
  } = data
  const w = right - left,
    h = bottom - top
  shape(w, h)
  check(
    [first, rows, lag, top, bottom, left, right].every(
      v => Number.isSafeInteger(v) && Math.abs(v) <= 1e12,
    ) &&
      first >= 0 &&
      rows > 0 &&
      left >= 0 &&
      top >= 0 &&
      typeof flippedX === 'boolean' &&
      typeof inverted === 'boolean' &&
      (white === undefined || (Number.isFinite(white) && white > 0)) &&
      [255, 65535].includes(alphaMax),
    issue,
  )
  const member = (key: string) => byName.get(key + '.npy')
  const image = member('image'),
    height = member('height'),
    x = member('x')
  const axis = member('x_axis')
  check(
    mapped
      ? (data.coordinates === 'map' || data.coordinates === 'map0') &&
          x &&
          member('y') &&
          height &&
          !axis
      : data.coordinates === undefined && !member('y'),
    issue,
  )
  const coordinates: Dataset['coordinates'] = data.coordinates
  async function coordinate(name: string) {
    const f = member(name)
    check(f && f.size <= w * h * 8 + 512, issue)
    const r = npy(await f.read())
    check(r.width === w && r.height === h && r.data instanceof Float64Array, issue)
    return r.data
  }
  if (laser)
    check(
      height &&
        !x &&
        !axis &&
        rows === 1 &&
        typeof data.laser?.vertical === 'boolean' &&
        Number.isFinite(data.laser.zero) &&
        Math.abs(data.laser.zero) <= 1e9 &&
        [1, -1].includes(data.laser.sign),
      issue,
    )
  if (planes)
    check(
      data.laser.zero === 0 &&
        data.scale?.z === 1 &&
        data.laser.axis?.sign === data.laser.sign &&
        (data.laser.extend === undefined || data.laser.extend === true),
      issue,
    )
  else check(data.laser?.axis === undefined && data.laser?.extend === undefined, issue)
  const table = planes ? checkedAxis(data.laser.axis, w) : undefined
  if (flat)
    check(
      image &&
        data.flat &&
        Number.isFinite(data.flat.target) &&
        data.flat.target > 0 &&
        (data.flat.saturation === null ||
          (Number.isFinite(data.flat.saturation) && data.flat.saturation > 0)) &&
        !inverted,
      issue,
    )
  check((image || height) && (!x || height) && (!axis || (!x && height)), issue)
  const settings = checkedSettings(data.settings, { defaults: { image, height } })
  check(!settings.offset, issue)
  const cut: Cut = {
    ...(laser && {
      laser: {
        vertical: data.laser.vertical,
        zero: data.laser.zero,
        sign: data.laser.sign,
        ...(table && { axis: table, ...(data.laser.extend && { extend: true }) }),
      },
    }),
    ...(flat && { flat: { target: data.flat.target, saturation: data.flat.saturation } }),
    first,
    rows,
    lag,
    flippedX,
    box: { top, bottom, left, right },
    scale: checkedScale(data.scale),
    settings,
  }
  let motion: Entry['motion']
  if (resampled) {
    const params = motionSettings(data.motion)
    check(
      cut.scale.pitch === params.pitch &&
        bottom <= motionLimit &&
        !data.laser &&
        !data.flat &&
        !microseconds &&
        clocks.every(k => !member(k)),
      issue,
    )
    const vector = (key: string) => {
      const f = member(key)
      check(f && f.size <= h * 8 + 512, issue)
      return async () => {
        const a = npy(await f.read()).data
        check(a instanceof Float64Array && a.length === h, issue)
        return a
      }
    }
    const lines = vector('line'),
      pulses = vector('source_encoder')
    motion = async () => {
      const m = motionMap(params, await lines(), await pulses(), top)
      const verify = async (key: string, expected: (i: number) => number) => {
        const values = await vector(key)()
        for (let i = 0; i < h; i++) {
          const v = expected(i)
          check(
            values[i] === v || (Number.isNaN(v) && Number.isNaN(values[i])),
            '等距取样的行映射不一致',
          )
        }
      }
      await verify('y_mm', i => (top + i) * m.pitch)
      await verify('error_mm', i => samplingError(m, m.pulse[i], top + i))
      const mapping = { ...cut, motion: m }
      for (const depth of [false, true])
        if (depth ? height : image) {
          const prefix = depth ? 'height_' : ''
          await verify(prefix + 'frame', i => original(mapping, i, depth).frame)
          await verify(prefix + 'row', i => original(mapping, i, depth).row)
        }
      return m
    }
  }
  const slot: Slot = { number: 1 }
  function assign(ch: Channel, key: number, src?: Source) {
    if (!src) return
    const flags = member((ch === 'image' ? 'image' : 'height') + '_flags')
    check(
      flags && flags.size <= w * h + 512 && src.size <= w * h * 8 * (ch === 'image' ? 4 : 1) + 512,
      issue,
    )
    slot[ch] = {
      ...src,
      path: name + '/' + src.path,
      key,
      async unpack() {
        const r = npy(await src!.read(), ch === 'image'),
          m = npy(await flags.read())
        check(
          r.width === w &&
            r.height === h &&
            r.data instanceof Float64Array &&
            m.width === w &&
            m.height === h &&
            m.data instanceof Uint8Array,
          issue,
        )
        r.mode = ch === 'image' ? 'image' : 'height'
        r.format =
          'NPZ · ' + (ch === 'height' ? 'Z' : ch === 'x' ? 'X' : r.channels >= 3 ? 'RGB' : '图像')
        if (resampled) r.format += ' · 等距'
        if (laser)
          r.format = ch === 'height' ? (planes ? 'NPZ · 标定高度' : 'NPZ · 光条位移') : 'NPZ · 光条峰值'
        if (table && ch === 'height') {
          const map = axisMap(table)
          const epsilon = (table.high - table.low) * 1e-12
          for (let i = 0; i < r.data.length; i++) {
            const z = r.data[i]
            if (Number.isNaN(z)) {
              check(m.data[i] & (rejection.invalid | rejection.absent), issue)
              continue
            }
            check(
              Number.isFinite(map.position(i % w, z)) &&
                (cut.laser!.extend || (z >= table.low - epsilon && z <= table.high + epsilon)),
              '标定高度与系数不一致',
            )
          }
        }
        if (ch === 'image') Object.assign(r, { inverted, alphaMax, white })
        if (flat && ch === 'image') {
          check(r.channels === 1, issue)
          const read = async (key: string, rows = 1) => {
            const a = member(key)
            check(a && a.size <= w * rows * 8 + 512, issue)
            const part = npy(await a.read())
            check(part.width === w && part.height === rows && part.channels === 1, issue)
            return part.data
          }
          const raw = await read('image_raw', h),
            rawFlags = await read('image_raw_flags', h)
          const bias = await read('flat_bias'),
            gain = await read('flat_gain')
          check(
            raw instanceof Float64Array &&
              rawFlags instanceof Uint8Array &&
              bias instanceof Float64Array &&
              gain instanceof Float64Array,
            issue,
          )
          const limit = cut.flat?.saturation ?? Infinity
          const mismatch = '平场灰度、原图或系数不一致'
          for (let x = 0; x < w; x++)
            check(
              Number.isNaN(gain[x])
                ? Number.isNaN(bias[x]) || Number.isFinite(bias[x])
                : Number.isFinite(gain[x]) && gain[x] > 0 && Number.isFinite(bias[x]),
              mismatch,
            )
          for (let k = 0; k < raw.length; k++) {
            const x = k % w,
              flag = rawFlags[k],
              v = raw[k]
            check(
              flag === rejection.absent ||
                flag === rejection.invalid ||
                (flag === 0 && Number.isFinite(v)),
              mismatch,
            )
            const result = !flag && v < limit ? (v - bias[x]) * gain[x] : NaN
            if (Number.isFinite(result)) check(m.data[k] === 0 && r.data[k] === result, mismatch)
            else check(m.data[k] === (flag || rejection.invalid) && Number.isNaN(r.data[k]), mismatch)
          }
          r.flat = { raw, rawFlags, bias, gain }
          r.format = 'NPZ · 平场灰度'
        }
        const mask = ch === 'x' ? rejection.x | rejection.absent : rejection.invalid | rejection.absent
        // Missing sentinel and display range are user choices, never bake them into the native mask.
        r.mask = Uint8Array.from(m.data, b => Number(!(b & mask)))
        if (m.data.some(b => !!(b & rejection.absent)))
          r.absent = Uint8Array.from(m.data, b => b & rejection.absent)
        if (ch === 'height') {
          if (mapped) {
            r.axis = await coordinate('x')
            r.worldY = await coordinate('y')
            r.coordinates = coordinates
            r.ordinate = 'z'
            r.format = 'NPZ · XYZ'
            for (let i = 0; i < r.data.length; i++) {
              const x = r.axis[i],
                y = r.worldY[i],
                z = r.data[i]
              if (
                !Number.isFinite(x) ||
                !Number.isFinite(y) ||
                !Number.isFinite(z) ||
                (coordinates === 'map0' && x === 0 && y === 0 && z === 0)
              )
                r.mask[i] = 0
            }
          } else if (axis) {
            check(axis.size <= w * h * 8 + 512, issue)
            const a = npy(await axis.read())
            check(
              a.data instanceof Float64Array &&
                a.width === w &&
                (a.height === 1 || a.height === h) &&
                a.channels === 1,
              issue,
            )
            r.axis = a.data
          }
        }
        if (ch === (image ? 'image' : 'height')) {
          if (microseconds) r.clockUs = true
          const acq: NonNullable<Raster['acquisition']> = {}
          for (const k of clocks) {
            const f = member(k)
            if (!f) continue
            check(f.size <= h * 8 + 512, issue)
            const a = npy(await f.read()).data
            check(a instanceof Float64Array && a.length === h, issue)
            acq[k] = a
          }
          if (Object.keys(acq).length) r.acquisition = acq
        }
        return r
      },
    }
  }
  assign('image', 0, image)
  assign('height', 1, height)
  if (!mapped) assign('x', 2, x)
  return {
    cut,
    motion,
    explicit: true,
    slots: [slot],
    info: {
      name,
      path,
      size,
      kind: height ? 'height' : 'image',
      frames: 1,
      files: 1,
      id: 0,
      text: false,
      issues: [],
    },
  }
}

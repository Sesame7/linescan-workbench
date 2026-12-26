import { check, rejection, shape, type Bounds, type Raster, type Dataset } from './model.ts'
import { checkedScale, checkedSettings, type Scale, type Settings } from './scale.ts'
import type { Channel, Entry, Slot } from './catalog.ts'
import type { Source } from './zip.ts'
import { npy } from './numeric.ts'

export const cutName = 'linescan_workbench_v1.npy'
export const cutLimit = 160 * 1024 * 1024
export const clocks = ['clock', 'counter', 'encoder'] as const
export interface Cut {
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
export function original(s: Pick<Cut, 'first' | 'rows' | 'lag' | 'box'>, line: number, depth = false) {
  const y = s.box.top + line + (depth ? s.lag : 0)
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
    meta && meta.size <= 65536 && size <= cutLimit && files.length === byName.size && files.length <= 24,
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
  check(data?.schema === 'linescan-workbench/cut-1' && data.box, issue)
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
  check((image || height) && (!x || height) && (!axis || (!x && height)), issue)
  const settings = checkedSettings(data.settings, { defaults: { image, height } })
  check(!settings.offset, issue)
  const cut: Cut = {
    first,
    rows,
    lag,
    flippedX,
    box: { top, bottom, left, right },
    scale: checkedScale(data.scale),
    settings,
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
        if (ch === 'image') Object.assign(r, { inverted, alphaMax, white })
        const mask = ch === 'x' ? rejection.x | rejection.absent : rejection.invalid | rejection.absent
        // Missing sentinel and display range are user choices, never bake them into the native mask.
        r.mask = Uint8Array.from(m.data, b => Number(!(b & mask)))
        if (m.data.some(b => !!(b & rejection.absent)))
          r.absent = Uint8Array.from(m.data, b => b & rejection.absent)
        if (ch === 'height') {
          if (axis) {
            check(axis.size <= w * 8 + 512, issue)
            const a = npy(await axis.read()).data
            check(a instanceof Float64Array && a.length === w, issue)
            r.axis = a
          }
        }
        if (ch === (microseconds && image ? 'image' : 'height')) {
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
  assign('x', 2, x)
  return {
    cut,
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

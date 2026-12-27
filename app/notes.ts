import {
  check,
  passAlias,
  version,
  type Bounds,
  type Dataset,
  type Group,
  type Location,
  type Methods,
  type Scalar,
} from './model.ts'
import { checkedScale, checkedSettings, type Settings, type Scale } from './scale.ts'
import { checkedLayout } from './raw.ts'
import { checkedBox } from './window.ts'
import { csvBlob, row } from './csv.ts'

export const decisions = { review: '待复核', defect: '异常', normal: '正常', skip: '忽略' }
export type Decision = keyof typeof decisions
export type Focus =
  | { kind: 'box' | 'pin' | 'row' | 'path'; channel: Scalar; box: Bounds; pins: Location[] }
  | { kind: 'cloud'; ids: number[] }
export type Context = { focus: Focus; settings: Settings; scale: Scale }
export type FrameBox = {
  file: string
  hash: string
  frame: number
  cols: number
  rows: number
  box: Bounds
}
export type Evidence = { digest: string; images: FrameBox[]; coordinates: number[] }
type Choice = Omit<Methods['open']['args'], 'verifyNote' | 'verifyProject' | 'locatePoint'>
export type Origin = Omit<Choice, 'id'> & {
  name: string
  folder: string
  bytes: number
  rawBytes?: number
}
export type Note = Context &
  Evidence & {
    source: Origin
    label: string
    comment: string
    status: Decision
    reading: string
  }
const schema = 'linescan-workbench/notes-1'
const invalid = '标注内容无效'
const maxBytes = 8 * 1024 * 1024
const maxNotes = 3000
export const folderOf = (path: string) => path.replaceAll('\\', '/').split('/').at(-1) ?? ''
export function originOf(ds: Dataset, choice: Choice): Origin {
  const { mode, solo, full, interpret } = choice
  return {
    name: ds.name,
    folder: folderOf(ds.path),
    bytes: ds.size,
    rawBytes: ds.rawBytes,
    mode,
    solo,
    full,
    interpret,
    raw: ds.raw,
  }
}
export function validateOrigin(source: Origin): Origin {
  check(source && typeof source === 'object', invalid)
  const { name, folder, bytes, mode, solo, full, interpret, raw, rawBytes } = source
  check(
    typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 1024 &&
      typeof folder === 'string' &&
      folder.length <= 1024,
    invalid,
  )
  check(
    Number.isSafeInteger(bytes) &&
      bytes >= 0 &&
      (rawBytes === undefined ||
        (Number.isSafeInteger(rawBytes) && rawBytes > 0 && rawBytes <= bytes)) &&
      (solo === undefined || Number.isSafeInteger(solo)) &&
      (full === undefined || typeof full === 'boolean'),
    invalid,
  )
  check(
    (mode === undefined || ['auto', 'matrix', 'xyz', 'xz', 'map', 'map0'].includes(mode)) &&
      (interpret === undefined || interpret === 'image' || interpret === 'height'),
    invalid,
  )
  return {
    name,
    folder,
    bytes,
    mode,
    solo,
    full,
    interpret,
    rawBytes,
    raw: raw ? checkedLayout(rawBytes ?? bytes, raw) : undefined,
  }
}
export function choiceFor(source: Origin, groups: Group[], kind = '标注'): Choice {
  const matches = groups.filter(
    g => g.size === source.bytes && (g.name === source.name || passAlias(g.name) === source.name),
  )
  const exact = matches.filter(g => folderOf(g.path) === source.folder)
  const found = exact.length ? exact : matches
  check(
    found.length === 1,
    found.length ? '存在多个同名数据组，请单独打开对应数据' : '请打开' + kind + '对应的原始数据',
  )
  const { mode, solo, full, interpret, raw } = source
  check((found[0].rawBytes != null) === !!raw, kind + '的 RAW 布局不匹配')
  if (raw) checkedLayout(found[0].rawBytes!, raw)
  return { id: found[0].id, mode, solo, full, interpret, raw }
}

const whole = (v: number) => Number.isSafeInteger(v) && v >= 0
function bounds(v: Bounds): Bounds {
  check(
    v && [v.left, v.top, v.right, v.bottom].every(whole) && v.left < v.right && v.top < v.bottom,
    invalid,
  )
  return { left: v.left, top: v.top, right: v.right, bottom: v.bottom }
}
export function checkedContext(c: Context, ds?: Dataset): Context {
  const scale = checkedScale(c.scale, ds)
  const settings = checkedSettings(c.settings, ds ?? { defaults: { image: true, height: true } })
  const f = c.focus
  check(f && typeof f === 'object', invalid)
  if (f.kind === 'cloud') {
    check(Array.isArray(f.ids) && f.ids.length <= 128 && f.ids.every(whole), invalid)
    if (ds) {
      const first = ds.pointOffset ?? 0
      check(
        ds.kind === 'points' &&
          f.ids.every(i => i >= first && i < first + (ds.pointRecords ?? ds.totalPoints!)),
        '点号超出当前点云',
      )
    }
    return { settings, scale, focus: { kind: 'cloud', ids: [...f.ids] } }
  }
  const { kind, channel } = f
  check(
    ['box', 'pin', 'row', 'path'].includes(kind) && (channel === 'image' || channel === 'height'),
    invalid,
  )
  const box = bounds(f.box)
  if (ds) {
    check(ds.kind !== 'points' && ds.defaults[channel], '标注所用通道不可用')
    checkedBox(ds, box)
  }
  check(
    Array.isArray(f.pins) && f.pins.length <= 128 && (kind !== 'path' || f.pins.length === 2),
    invalid,
  )
  const pins = f.pins.map(p => {
    check(
      p &&
        whole(p.col) &&
        whole(p.line) &&
        p.col >= box.left &&
        p.col < box.right &&
        p.line >= box.top &&
        p.line < box.bottom,
      invalid,
    )
    return { col: p.col, line: p.line }
  })
  check(kind !== 'row' || box.bottom === box.top + 1, invalid)
  return { settings, scale, focus: { kind, channel, box, pins } }
}

function clean(n: Note): Note {
  check(
    n && typeof n === 'object' && typeof n.status === 'string' && Object.hasOwn(decisions, n.status),
    invalid,
  )
  for (const value of [n.label, n.comment, n.reading])
    check(typeof value === 'string' && value.length <= 2048 && !value.includes('\0'), invalid)
  check(
    n.label.trim().length > 0 &&
      n.label.length <= 80 &&
      typeof n.digest === 'string' &&
      /^[0-9a-f]{64}$/.test(n.digest),
    invalid,
  )
  const context = checkedContext(n)
  const { coordinates, images } = n
  check(
    Array.isArray(coordinates) &&
      coordinates.length === (n.focus.kind === 'cloud' ? n.focus.ids.length * 3 : 0) &&
      coordinates.every(Number.isFinite),
    invalid,
  )
  check(Array.isArray(images) && images.length <= 4096, invalid)
  const frames = images.map(it => {
    check(
      it &&
        typeof it.file === 'string' &&
        it.file.length <= 1024 &&
        typeof it.hash === 'string' &&
        /^[a-f0-9]{64}$/.test(it.hash) &&
        !/[\\/\u0000-\u001f]/.test(it.file) &&
        whole(it.frame) &&
        whole(it.cols) &&
        whole(it.rows),
      invalid,
    )
    const box = bounds(it.box)
    check(box.right <= it.cols && box.bottom <= it.rows, invalid)
    return { file: it.file, hash: it.hash, frame: it.frame, cols: it.cols, rows: it.rows, box }
  })
  return {
    ...context,
    source: validateOrigin(n.source),
    label: n.label.trim(),
    status: n.status,
    comment: n.comment.trim(),
    reading: n.reading,
    digest: n.digest,
    images: frames,
    coordinates,
  }
}
export function checkedNotes(list: Note[]): Note[] {
  check(Array.isArray(list) && list.length <= maxNotes, '单份文件最多 3,000 条标注')
  return list.map(clean)
}
export function notesFile(list: Note[]) {
  const blob = new Blob([JSON.stringify({ schema, version, notes: checkedNotes(list) }) + '\n'], {
    type: 'application/json',
  })
  check(blob.size <= maxBytes, '标注文件超过 8 MiB，请分批保存')
  return blob
}
export async function readNotes(file: Blob) {
  check(file.size <= maxBytes, '标注文件超过 8 MiB')
  let data
  try {
    data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法解析标注文件')
  }
  check(data?.schema === schema, '标注文件版本不兼容')
  return checkedNotes(data.notes)
}
export function notesCSV(list: Note[]) {
  return csvBlob([
    row([
      'label',
      'decision',
      'comment',
      'source',
      'view',
      'channel',
      'left',
      'top',
      'right_exclusive',
      'bottom_exclusive',
      'points_or_pins',
      'source_xyz',
      'line_offset',
      'reading',
      'source_digest',
    ]),
    ...list.map(n => {
      const f = n.focus,
        box = f.kind === 'cloud' ? undefined : f.box
      return row([
        n.label,
        n.status,
        n.comment,
        n.source.name,
        f.kind,
        f.kind === 'cloud' ? 'xyz' : f.channel,
        box?.left,
        box?.top,
        box?.right,
        box?.bottom,
        f.kind === 'cloud' ? f.ids.join(' ') : f.pins.map(p => p.col + ':' + p.line).join(' '),
        n.coordinates.join(' '),
        n.settings.offset,
        n.reading,
        n.digest,
      ])
    }),
  ])
}

/** Only confirmed image rectangles can be exported as detection targets. */
export const isBox = (n: Note) =>
  n.status === 'defect' && n.focus.kind === 'box' && n.focus.channel === 'image' && n.images.length > 0
export function coco(list: Note[]) {
  const images: { id: number; file_name: string; width: number; height: number }[] = []
  const digests = new Map<string, string>()
  const categories: { id: number; name: string }[] = []
  const annotations = []
  const known = new Map<string, number>()
  for (const n of list.filter(isBox)) {
    const tag = n.label
    let category = categories.find(c => c.name === tag)
    if (!category) {
      category = { id: categories.length + 1, name: tag }
      categories.push(category)
    }
    for (const { file, hash, cols, rows, box: b } of n.images) {
      const prefix = n.source.folder
      check(
        !/[\\/:]/.test(prefix) &&
          prefix !== '.' &&
          prefix !== '..' &&
          file !== '.' &&
          file !== '..' &&
          file &&
          !file.includes(':'),
        '原图名称不适合导出',
      )
      const name = prefix ? prefix + '/' + file : file
      check(!digests.has(name) || digests.get(name) === hash, '同名图像的内容不同，请分开导出')
      digests.set(name, hash)
      let id = known.get(name)
      if (!id) {
        id = images.length + 1
        images.push({ id, file_name: name, width: cols, height: rows })
        known.set(name, id)
      }
      check(
        images[id - 1].width === cols && images[id - 1].height === rows,
        '存在同名异尺寸图像，请分开导出',
      )
      const w = b.right - b.left,
        h = b.bottom - b.top
      annotations.push({
        id: annotations.length + 1,
        image_id: id,
        category_id: category.id,
        bbox: [b.left, b.top, w, h],
        area: w * h,
        iscrowd: 0,
      })
    }
  }
  check(annotations.length, '没有已确认的图像异常框')
  return { images, categories, annotations }
}

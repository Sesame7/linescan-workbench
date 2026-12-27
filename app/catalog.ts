import type { Frame, Group, Index, Input, Kind } from './model.ts'
import { MAX_FILE, leaf, check, message, projectArchive, relativeNames } from './model.ts'
import { zipIndex, type Source } from './zip.ts'
import { RAW } from './raw.ts'
import { isTiff, independentTiff } from './tiff-pages.ts'
import { cutEntry, cutName, type Cut } from './cut.ts'
import { lasPages } from './laz.ts'
import { pointPages } from './points.ts'
import { tablePages } from './tables.ts'
import { recordingEntry } from './recording.ts'
import { streamSuffix } from './line-stream.ts'
import { organizedPairs } from './organized.ts'

export const IMAGE = /^(bmp|tif|tiff|png|jpg|jpeg|webp|pgm|pfm|npy)$/i
export const TEXT = /^(csv|tsv|txt|asc)$/i
export const CLOUD = /^(ply|pcd|xyz|pts|xyzrgb|obj|stl|las|laz)$/i
export const ext = (path: string) => path.split('.').pop()!.toLowerCase()
export const parent = (path: string) => path.split('/').slice(0, -1).join('/')
export const order = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' })
export type Channel = 'image' | 'height' | 'x'
export type FileRef = { path: string; size: number; archive?: string }
export type Omission = FileRef & { reason: string; detail?: string }
export interface RecordFile extends Source {
  archive?: string
  pointPage?: Group['pointPage']
  key: number
  mapRole?: 'xyz' | 'rgb'
  separate?: boolean
  label?: string
  unpack?: () => Promise<import('./model.ts').Decoded>
}
export interface Slot {
  number: number
  image?: RecordFile
  height?: RecordFile
  x?: RecordFile
}
export interface Entry {
  container?: FileRef & Source
  motion?: () => Promise<import('./motion.ts').Motion>
  recording?: () => Promise<{ slot: Slot } & NonNullable<import('./model.ts').Dataset['recording']>>
  annotation?: RecordFile
  cut?: Cut
  timing?: RecordFile
  info: Group
  slots: Slot[]
  explicit: boolean
}

export function describe(slot: Slot): Frame {
  return { number: slot.number, image: slot.image?.path, height: slot.height?.path, x: slot.x?.path }
}
function clean(name: string) {
  const parts = name.replaceAll('\\', '/').split('/')
  if (
    parts.some(
      p => !p || p.startsWith('.') || p === '__MACOSX' || /^[a-z]:/i.test(p) || /[\x00-\x1F]/.test(p),
    )
  )
    return ''
  return parts.join('/')
}
function exclusion(src: Source) {
  const suffix = ext(src.path)
  if (!src.path) return 'hidden_or_invalid_path'
  if (!src.size) return 'empty_file'
  if (src.size > MAX_FILE && !((RAW.test(suffix) || isTiff(src.path)) && src.slice)) return 'size_limit'
  if (
    /(^|\/)(?:radar[-_].*\.txt|SHA256SUMS\.txt|archives\.csv|files\.csv|inventory\.csv|skipped\.csv|readme\.txt)$/i.test(
      src.path,
    )
  )
    return 'metadata'
  if (!IMAGE.test(suffix) && !TEXT.test(suffix) && !CLOUD.test(suffix) && !RAW.test(suffix))
    return 'unsupported_type'
}
function folderTag(folder: string): Channel | undefined {
  const tag = leaf(folder)
  if (/^(?:gray|grey|grayscale|intensity|image|images|texture|rgb|2d)$/i.test(tag)) return 'image'
  if (/^(?:height|heights|depth|range|r|z)$/i.test(tag)) return 'height'
  if (/^x$/i.test(tag)) return 'x'
}
function frameKey(file: RecordFile, siblingFolders: Set<string>) {
  const path = file.path,
    folder = parent(path),
    name = leaf(path)
  const suffix = ext(name)
  const isLR = /^LR-[23]D$/i.test(leaf(folder))
  const channelDir = siblingFolders.has(parent(folder)) ? folderTag(folder) : undefined
  const dir = isLR || channelDir ? parent(folder) : folder
  let stem = name.slice(0, -suffix.length - 1)
  const ts = stem.match(/^(\d+)~\d{4}[-_]/)
  if (ts) stem = ts[1]
  let channel: Channel = channelDir ?? 'image'
  let explicit = !!channelDir
  const tag = stem.match(/(?:^|[_ .~-])(r|x|z|range|depth|height|gray|grey|intensity|texture|rgb)$/i)
  if (tag) {
    channel = /^x$/i.test(tag[1]) ? 'x' : /^(r|z|height|depth|range)$/i.test(tag[1]) ? 'height' : 'image'
    stem = stem.slice(0, -tag[0].length)
    explicit = true
  } else {
    const prefix = stem.match(/^(r|x|z|range|depth|height|gray|grey|intensity|rgb)[_.-](\d+)$/i)
    if (prefix) {
      channel = /^x$/i.test(prefix[1])
        ? 'x'
        : /^(r|z|height|depth|range)$/i.test(prefix[1])
          ? 'height'
          : 'image'
      stem = prefix[2]
      explicit = true
    }
  }
  const match = stem.match(/^(.*?)(\d+)$/)
  const id = match ? Number(match[2]) : 1
  const numbered = !!match && Number.isSafeInteger(id) && id <= 2_147_483_647
  const prefix = (numbered ? match![1] : stem).replace(/[_ .~-]+$/g, '')
  if ((!IMAGE.test(suffix) && !RAW.test(suffix)) || (match && !numbered)) {
    return {
      key: 'single:' + file.key,
      id: 1,
      channel: 'image' as Channel,
      path: folder,
      label: name,
      explicit: false,
    }
  }
  const family = explicit || ts || isLR ? 'pair' : suffix
  const base = JSON.stringify([dir, prefix.toLowerCase(), numbered, RAW.test(suffix)])
  const key = !numbered && !explicit ? 'single:' + file.key : JSON.stringify([base, family])
  return {
    key,
    id,
    channel,
    path: dir,
    label: prefix || leaf(dir) || '连续扫描',
    explicit,
    base,
    family,
  }
}
function inferKind(file: RecordFile): Kind {
  const suffix = ext(file.path)
  return CLOUD.test(suffix)
    ? 'points'
    : TEXT.test(suffix)
      ? 'table'
      : /^(npy|pfm)$/.test(suffix)
        ? 'height'
        : 'image'
}
/** A mask is never a negative example just because its companion is missing.
 * Consume only unambiguous one-to-one pairs with an explicit naming convention. */
function matchMasks(files: RecordFile[]) {
  const groups = new Map<string, { images: RecordFile[]; masks: RecordFile[] }>()
  for (const file of files) {
    if (!/^(bmp|png|pgm|tiff?|jpe?g|webp)$/.test(ext(file.path))) continue
    const path = file.path.toLowerCase(),
      dir = parent(path)
    const base = leaf(path).slice(0, -ext(path).length - 1)
    const suffix = /_(?:mask|label)$/
    const maskDir = /^(?:masks|labels)$/.test(leaf(dir))
    const ground = /^(?:(.*)\/)?ground_truth\/([^/]+)$/.exec(dir)
    const mask = maskDir || ground || suffix.test(base)
    if (mask && /^(jpe?g|webp)$/.test(ext(path))) continue
    const folder = ground
      ? [ground[1], 'test', ground[2]].filter(Boolean).join('/')
      : maskDir
        ? [parent(dir), 'images'].filter(Boolean).join('/')
        : dir
    const key = folder + '/' + base.replace(suffix, '')
    const found = groups.get(key) ?? { images: [], masks: [] }
    if (mask) found.masks.push(file)
    else found.images.push(file)
    groups.set(key, found)
  }
  const pairs = new Map<RecordFile, RecordFile>()
  for (const { images, masks } of groups.values())
    if (images.length === 1 && masks.length === 1) pairs.set(images[0], masks[0])
  return pairs
}
export function groupFiles(input: RecordFile[]) {
  const { pairs, rest: files } = organizedPairs(input)
  const pending = new Map<
    string,
    { label: string; path: string; explicit: boolean; map: Map<number, Slot> }
  >()
  const singles: RecordFile[] = []
  // Only merge sibling channel folders when an actual range channel and a companion exist.
  const channels = new Map<string, Set<Channel>>()
  for (const f of files) {
    if (!IMAGE.test(ext(f.path)) && !RAW.test(ext(f.path))) continue
    const dir = parent(f.path),
      tag = folderTag(dir)
    if (!tag) continue
    const root = parent(dir),
      present = channels.get(root) ?? new Set<Channel>()
    present.add(tag)
    channels.set(root, present)
  }
  const siblingFolders = new Set(
    [...channels].filter(([, v]) => v.has('height') && v.size > 1).map(([k]) => k),
  )
  const parsed = files.map(file => ({ file, meta: frameKey(file, siblingFolders) }))
  const pairKeys = new Map<string, string>()
  for (const { meta } of parsed)
    if (meta.base && meta.channel === 'height') pairKeys.set(meta.base, meta.key)
  const masks = matchMasks(files)
  for (const { file, meta } of parsed)
    if (meta.channel !== 'image' || (meta.base && pairKeys.has(meta.base))) masks.delete(file)
  const attached = new Set(masks.values())
  for (const { file, meta } of parsed) {
    if (attached.has(file)) continue
    if (masks.has(file)) {
      pending.set('annotated:' + file.key, {
        label: leaf(file.path),
        path: parent(file.path),
        explicit: false,
        map: new Map([[1, { number: 1, image: file }]]),
      })
      continue
    }
    const { label, path, id, channel, explicit } = meta
    // A plain numbered intensity image may accompany matching 001_R / 001_X files.
    const key = (meta.base && pairKeys.get(meta.base)) || meta.key
    let bucket = pending.get(key)
    if (!bucket) {
      bucket = { label, path, explicit, map: new Map() }
      pending.set(key, bucket)
    }
    const row = bucket.map.get(id) ?? { number: id }
    if (row[channel]) {
      singles.push(file)
      continue
    }
    row[channel] = file
    bucket.map.set(id, row)
    bucket.explicit ||= explicit
  }
  const entries: Entry[] = []
  function add(name: string, path: string, slots: Slot[], explicit: boolean, issue?: string) {
    const all = slots.flatMap(f => [f.image, f.height, f.x].filter((x): x is RecordFile => !!x))
    if (!slots.some(f => f.image || f.height)) {
      for (const f of slots) {
        f.height = f.x
        delete f.x
      }
    }
    const kind = slots.length > 1 ? 'sequence' : slots[0].height ? 'height' : inferKind(all[0])
    if (all.length === 1 && !all[0].mapRole) name = all[0].label ?? leaf(all[0].path)
    else if (slots.length === 1 && slots[0].x && slots[0].height) name = slots[0].number + ' · R/X'
    const info: Group = {
      id: 0,
      name,
      path,
      kind,
      size: all.reduce((n, f) => n + f.size, 0),
      files: all.length,
      frames: slots.length,
      text: TEXT.test(ext(all[0].path)),
      issues: issue ? [issue] : [],
    }
    if (RAW.test(ext(all[0].path))) info.rawBytes = all[0].size
    if (all.length === 1 && all[0].pointPage) info.pointPage = all[0].pointPage
    if (all.length === 1 && !all[0].mapRole && ext(all[0].path) === 'npy') info.array = true
    const annotation = masks.get(all[0])
    if (annotation) {
      info.annotation = leaf(annotation.path)
      info.files++
      info.size += annotation.size
    }
    entries.push({ info, slots, explicit, annotation })
  }
  for (const { label, path, slot, truth } of pairs) {
    if (truth) masks.set(slot.image ?? slot.height!, truth)
    add(label, path, [slot], true)
  }
  for (const { label, path, explicit, map } of pending.values()) {
    const slots = Array.from(map.values()).sort((a, b) => a.number - b.number)
    // A timestamp suffix or a few isolated numbers should not allocate a huge sequence.
    if (
      slots.length > 1 &&
      (slots.at(-1)!.number - slots[0].number + 1 > Math.max(slots.length * 8, 32) ||
        slots.some(s => s.image?.separate || s.height?.separate || s.x?.separate))
    ) {
      for (const slot of slots) add(label + ' ' + slot.number, path, [slot], explicit)
    } else add(label, path, slots, explicit)
  }
  for (const file of singles)
    add(
      leaf(file.path),
      parent(file.path),
      [{ number: 1, image: file }],
      false,
      '文件编号重复，已单独列出',
    )
  const rank = (e: Entry) =>
    e.info.rawBytes
      ? 4
      : e.info.kind === 'sequence'
        ? /(?:^|[-_])out$/i.test(leaf(e.info.path))
          ? 0
          : 1
        : /cleaned profiles/i.test(e.info.path)
          ? 3
          : 2
  entries.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      order.compare(a.info.path, b.info.path) ||
      order.compare(a.info.name, b.info.name),
  )
  entries.forEach((e, i) => (e.info.id = i))
  return entries
}
function distinguishNames(groups: Group[]) {
  const byName = new Map<string, Group[]>()
  for (const g of groups) {
    const list = byName.get(g.name) ?? []
    list.push(g)
    byName.set(g.name, list)
  }
  for (const list of byName.values()) {
    if (list.length < 2) continue
    const names = relativeNames(list, ' · ')
    for (const [i, g] of list.entries()) if (names[i] !== g.name) g.caption = names[i]
  }
}
export async function catalog(
  items: Input[],
  allowEmpty = false,
): Promise<{ index: Index; entries: Entry[]; omissions: Omission[] }> {
  check(items.length <= 30000, '一次最多选择 30,000 个文件')
  const files: RecordFile[] = []
  const containers: Entry[] = []
  const notes: string[] = []
  const omissions: Omission[] = []
  function skip({ path, size, archive }: FileRef, reason: string, detail?: string) {
    const p = path.replaceAll('\\', '/')
    const safe = /(?:^|\/)(?:\.\.|[a-z]:)(?:\/|$)|^\//i.test(p) ? leaf(p) : p
    omissions.push({ path: safe.replace(/[\x00-\x1F]/g, '_'), size, archive, reason, detail })
  }
  let total = 0
  function put(source: Source & { archive?: string }, file?: Blob) {
    total++
    const path = clean(source.path)
    if (streamSuffix.test(path) && source.size && source.size <= MAX_FILE) {
      const container = { ...source, path }
      containers.push({ ...recordingEntry(leaf(path), parent(path), source, file), container })
      return
    }
    const reason = exclusion({ ...source, path })
    if (reason) {
      if (reason === 'size_limit' && notes.length < 5) notes.push(leaf(path) + ' 超过 256 MiB')
      skip(source, reason)
      return
    }
    files.push({ ...source, path, key: files.length })
  }
  for (const item of items) {
    const path = clean(item.path),
      file = item.file,
      suffix = ext(path)
    try {
      if (projectArchive.test(path)) {
        total++
        skip({ path, size: file.size }, 'metadata')
      } else if (!path || !file.size) {
        total++
        skip({ path: item.path, size: file.size }, path ? 'empty_file' : 'hidden_or_invalid_path')
      } else {
        const pages = /^la[sz]$/.test(suffix)
          ? await lasPages(file, suffix === 'laz')
          : /^(pts|xyzrgb|xyz)$/.test(suffix)
            ? await tablePages(file, suffix)
            : await pointPages(file, suffix)
        if (pages) {
          total++
          const source = files.length
          for (const { first, count, total: points, size, unpack, read } of pages)
            files.push({
              pointPage: { file: source, first, count, total: points },
              path,
              key: files.length,
              size,
              unpack,
              read,
              label: `${leaf(path)} · ${first + 1}–${first + count} / ${points}`,
            })
        } else if (suffix === 'zip' || suffix === 'npz') {
          const members = await zipIndex(file)
          if (members.some(m => m.path === cutName)) {
            containers.push({
              ...(await cutEntry(leaf(path), parent(path), members)),
              container: { path, size: file.size, read: () => file.arrayBuffer() },
            })
            total++
          } else {
            // Public LR ZIPs share their internal root. Other archives keep their own namespace.
            const prefix = /^lr-(out|in)-\d+-\d+\.zip$/i.test(leaf(path)) ? parent(path) : path
            if (!members.length) {
              total++
              skip({ path, size: file.size }, 'empty_archive')
            }
            for (const member of members)
              put({ ...member, archive: path, path: prefix ? prefix + '/' + member.path : member.path })
          }
        } else
          put(
            {
              path,
              size: file.size,
              read: () => file.arrayBuffer(),
              slice: (start, end) => file.slice(start, end).arrayBuffer(),
            },
            file,
          )
      }
    } catch (error) {
      total++
      skip({ path, size: file.size }, 'index_error', message(error))
      if (notes.length < 5) notes.push(leaf(path) + ' · ' + message(error))
    }
    check(total <= 60000 && files.length + containers.length <= 30000, '文件太多，请选择更小的目录')
  }
  // Only the explicit sidecar convention can attach a log. An ambiguous
  // name never borrows another group's timestamps.
  const sidecar = /\.timing\.(csv|tsv)$/i
  const logs = files.filter(f => sidecar.test(f.path))
  if (files.length > 1) {
    const numbered = files.filter(
      f =>
        f.slice &&
        isTiff(f.path) &&
        /\d/.test(leaf(f.path)) &&
        !/\/LR-3D\/\d+_[RX]\.tiff$/i.test(f.path),
    )
    for (let i = 0; i < numbered.length; i += 12)
      await Promise.all(
        numbered.slice(i, i + 12).map(async f => {
          if (await independentTiff(f)) f.separate = true
        }),
      )
  }
  const entries = groupFiles(files.filter(f => !sidecar.test(f.path)))
  for (const item of containers) {
    item.info.id = entries.length
    item.info.containerBytes = item.container?.size
    entries.push(item)
  }
  if (logs.length) {
    const byName = new Map<string, Entry[]>()
    const key = (dir: string, name: string) => dir + '/' + name.toLowerCase()
    for (const e of entries) {
      const { name, path, kind, files } = e.info
      if (kind === 'points') continue
      const prefix = files === 1 ? name.replace(/\.[^.]+$/, '') : name
      const label = key(path, prefix),
        list = byName.get(label) ?? []
      list.push(e)
      byName.set(label, list)
    }
    const attached = new Map<Entry, RecordFile[]>()
    for (const log of logs) {
      const list = byName.get(key(parent(log.path), leaf(log.path).replace(sidecar, '')))
      if (list?.length !== 1) {
        skip(log, list?.length ? 'ambiguous_timing' : 'unmatched_timing')
        continue
      }
      const e = list[0],
        items = attached.get(e) ?? []
      items.push(log)
      attached.set(e, items)
    }
    for (const [e, items] of attached) {
      if (items.length !== 1) {
        for (const log of items) skip(log, 'duplicate_timing')
        continue
      }
      const log = items[0]
      e.timing = log
      e.info.timing = log.path
      e.info.size += log.size
      e.info.files++
    }
    if (
      logs.length !== Array.from(attached.values()).filter(a => a.length === 1).length &&
      notes.length < 5
    )
      notes.push('时序文件未能唯一匹配，可在采集校对中单独打开')
  }
  check(allowEmpty || entries.length, notes[0] || '未找到可读取的图像、轮廓或点云')
  const groups = entries.map(e => e.info)
  distinguishNames(groups)
  return { index: { groups, total, skipped: omissions.length, notes }, entries, omissions }
}

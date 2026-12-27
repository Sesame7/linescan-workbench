import { sha256 } from './digest.ts'
import { displayLabel, english } from './locale.ts'
import { channelAt, rejectionAt, imageFlag, readSection, whiteOf, axisX } from './raster.ts'
import { interpretMap, canMap, mapMode } from './coordinate-map.ts'
import {
  LRU,
  passAlias,
  rejection,
  check,
  leaf,
  lineCount,
  sourceAt,
  rowsForFrame,
  recordAt,
  MAX_FILE,
  type Dataset,
  type Decoded,
  type Input,
  type Location,
  type Methods,
  type Options,
  type Raster,
  type Scalar,
  type Section,
  type TextMode,
} from './model.ts'
import {
  catalog,
  ext,
  describe,
  IMAGE,
  type Channel,
  type Entry,
  type Omission,
  type RecordFile,
  type Slot,
} from './catalog.ts'
import { decodeImage } from './images.ts'
import { textData, arrayAsTable, textLimit } from './tables.ts'
import { pcd, ply } from './points.ts'
import { stl } from './stl.ts'
import { las, lasHeader } from './las.ts'
import { laz } from './laz.ts'
import { scaleFor, rawPixel } from './palette.ts'
import { example } from './sample.ts'
import { referenceFiles } from './reference.ts'
import { gaugeFile } from './gauge.ts'
import { stripFiles } from './strip.ts'
import { Registration, type Calibration } from './register.ts'
import { tiffPages, isTiff, singleTiff } from './tiff-pages.ts'
import { RAW, checkedLayout, previewRaw, rawRaster, streamSlots, type Layout } from './raw.ts'

export type Signatures = Record<string, [string, string]>
async function decode(file: RecordFile, mode: TextMode, raw?: Layout): Promise<Decoded> {
  if (file.unpack) return file.unpack()
  if (file.mapRole && isTiff(file.path)) return singleTiff(file)
  const suffix = ext(file.path)
  check(file.size <= MAX_FILE, '请单独打开超过 256 MiB 的 RAW 或 TIFF 文件')
  const bytes = await file.read()
  if (RAW.test(suffix)) {
    check(raw, '请指定 RAW 文件的行宽与格式')
    return rawRaster(bytes, raw)
  }
  if (suffix === 'npy') return arrayAsTable(await decodeImage(bytes, suffix), mode)
  if (IMAGE.test(suffix)) return decodeImage(bytes, suffix)
  if (suffix === 'pcd') return pcd(bytes, mode)
  if (suffix === 'ply') return ply(bytes)
  if (suffix === 'stl') return stl(bytes)
  if (suffix === 'las' || suffix === 'laz') {
    const header = lasHeader(bytes)
    return header.compressed ? laz(bytes, header) : las(bytes, header)
  }
  check(bytes.byteLength <= textLimit, '单个文本超过 128 MiB，请分段打开')
  return textData(new TextDecoder().decode(bytes), suffix, mode)
}
export async function readRecord(file: RecordFile, mode: TextMode = 'auto', raw?: Layout) {
  if (file.mapRole === 'rgb') mode = 'matrix'
  return interpretMap(await decode(file, mode, raw), file.path, mode)
}
function rasterBytes(r: Raster) {
  const parts = [
    r.embeddedImage?.data,
    r.embeddedImage?.absent,
    r.embeddedImage?.mask,
    ...Object.values(r.embeddedImage?.acquisition ?? {}),
    r.axis,
    r.worldY,
    r.mask,
    r.absent,
    r.flat?.raw,
    r.flat?.rawFlags,
    r.flat?.bias,
    r.flat?.gain,
    ...Object.values(r.acquisition ?? {}),
  ]
  return (
    r.data.buffer.byteLength +
    (r.transect ? r.width * 24 : 0) +
    parts.reduce((n, a) => n + (a?.byteLength ?? 0), 0)
  )
}
export class Engine {
  private reference = false
  private strip = false
  get groups() {
    return this.entries.map(e => e.info)
  }
  get timing() {
    return this.entries[this.active.id]?.timing
  }
  get annotation() {
    return this.entries[this.active.id]?.annotation
  }
  async referenceMask() {
    const file = this.annotation,
      ds = this.active
    check(file && ds.frames === 1, '此数据没有独立参考掩膜')
    const r = isTiff(file.path)
      ? await singleTiff(file)
      : await decodeImage(await file.read(), ext(file.path))
    check(ds.cols === r.width && ds.rows === r.height, '参考掩膜与原图尺寸不符')
    return r
  }
  get singleImage() {
    return this.active.frames === 1 ? this.entries[this.active.id]?.slots[0]?.image : undefined
  }
  get annotatedImage() {
    return this.annotation ? this.singleImage : undefined
  }
  get annotatedSource() {
    return this.annotation && this.active.frames === 1
      ? (this.singleImage ?? this.entries[this.active.id].slots[0]?.height)
      : undefined
  }
  private gauge = false
  private entries: Entry[] = []
  private omissions: Omission[] = []
  get directory() {
    return { entries: this.entries, omissions: this.omissions }
  }
  private rasters = new LRU<Raster>(256 * 1024 * 1024)
  private demo?: Raster[]
  private signatures: Signatures
  private slots = new Map<number, Slot>()
  private mode: TextMode = 'auto'
  private raw?: Layout
  active!: Dataset
  points?: Extract<Decoded, { kind: 'points' }>
  private calibration?: Calibration
  private warp?: Registration
  private other = new Map<number, RecordFile>()
  private ranges: Signatures
  constructor(signatures: Signatures = {}, calibration?: Calibration, ranges: Signatures = {}) {
    this.signatures = signatures
    this.calibration = calibration
    this.ranges = ranges
  }
  // Resolve a new group independently so a failed import keeps the old viewer usable.
  async select(options: Methods['open']['args']) {
    const next = new Engine(this.signatures, this.calibration, this.ranges)
    next.entries = this.entries
    next.omissions = this.omissions
    next.demo = this.demo
    next.reference = this.reference
    next.strip = this.strip
    next.gauge = this.gauge
    await next.open(options)
    return next
  }
  /** Reuse the active camera interpretation, including byte layout and channel override. */
  async imageReference(id: number) {
    const ds = this.active
    if (ds.id === id) return this
    return this.select({
      id,
      raw: ds.raw,
      mode: ds.textMode,
      interpret: ds.canReinterpret ? 'image' : undefined,
    })
  }
  async previewRaw(id: number, layout: Layout) {
    const slot = this.entries[id]?.slots[0]
    const file = slot?.image ?? slot?.height ?? slot?.x
    if (file && RAW.test(ext(file.path))) return previewRaw(file, layout)
  }
  async index(items: Input[], demo?: boolean, reference = false, gauge = false, strip = false) {
    this.reference = reference
    this.strip = strip
    if (strip) items = stripFiles()
    this.gauge = gauge
    if (reference) items = referenceFiles()
    if (gauge) items = [gaugeFile()]
    this.resetCache()
    this.points = undefined
    if (demo) {
      const result = example()
      this.demo = result.rasters
      this.entries = [result.entry]
      this.omissions = []
      if (english) result.entry.info.displayName = displayLabel(result.entry.info.name)
      return { groups: [result.entry.info], skipped: 0, total: 3, notes: [] }
    }
    this.demo = undefined
    const index = await this.indexFiles(items)
    if (english && (reference || gauge || strip))
      for (const { info } of this.entries) info.displayName = displayLabel(info.name)
    return index
  }
  async indexFiles(items: Input[], allowEmpty = false) {
    const { entries, index, omissions } = await catalog(items, allowEmpty)
    this.entries = entries
    this.omissions = omissions
    return index
  }
  /** The final R/X pair in the curated OUT scan supplies the 795-row lag.
   * Verify the tail itself before exempting its absent gray frame. */
  async depthTail(e: Entry) {
    const last = e.slots.at(-1)
    if (
      last?.number !== 133 ||
      last.image ||
      !last.height ||
      !e.slots.some(s => s.number === 132 && s.image)
    )
      return
    try {
      if ((await this.detect([last])) === 'out') return last.number
    } catch {
      /* The ordinary payload check will report an unreadable tail. */
    }
  }
  private async detect(slots: Slot[]): Promise<Dataset['presets']> {
    if (this.demo) return 'demo'
    // A name alone never activates the LR calibration. Match one actual image from the public manifest.
    const img = slots.find(s => s.image && Object.hasOwn(this.signatures, leaf(s.image.path)))?.image
    if (!img && globalThis.crypto?.subtle && Object.keys(this.ranges).length) {
      const r = slots.find(
        s => s.height?.size === 15570646 && /^\d+_R\.tiff$/i.test(leaf(s.height.path)),
      )
      if (!r?.height) return ''
      const hash = await sha256(await r.height.read())
      const [dir, frame] = this.ranges[hash] ?? []
      return frame === String(r.number) && (dir === 'out' || dir === 'in') ? dir : ''
    }
    if (!img || img.size !== 3892278 || !globalThis.crypto?.subtle) return ''
    const [direction, hash] = this.signatures[leaf(img.path)]
    const actual = await sha256(await img.read())
    return hash === actual && (direction === 'out' || direction === 'in') ? direction : ''
  }
  private loading = new Map<string, Promise<Decoded>>()
  private resetCache() {
    this.loading.clear()
    this.rasters.clear()
  }
  private async get(file: RecordFile): Promise<Decoded> {
    if (this.demo) return this.demo[file.key]
    const key = this.mode + ':' + file.key
    const hit = this.rasters.get(key) ?? this.loading.get(key)
    if (hit) return hit
    // Rendering and a long-running check may need the same frame at once.
    // Unsuccessful reads are retryable. A late result from another source
    // must never replace the currently active cached frame.
    const task = readRecord(file, this.mode, this.raw)
    this.loading.set(key, task)
    try {
      const value = await task
      if (this.loading.get(key) === task && value.kind === 'raster')
        this.rasters.set(key, value, rasterBytes(value))
      return value
    } finally {
      if (this.loading.get(key) === task) this.loading.delete(key)
    }
  }
  async open({
    id,
    mode = 'auto',
    solo,
    full,
    raw,
    interpret,
  }: Methods['open']['args']): Promise<Dataset> {
    let entry = this.entries[id]
    check(entry, '找不到该组文件')
    let recording: Dataset['recording']
    if (entry.recording) {
      check(!raw && !interpret, '采集记录按声明的通道读取')
      const { slot, ...metadata } = await entry.recording()
      recording = metadata
      entry = { ...entry, slots: [slot] }
    }
    this.mode = mode
    if (raw && entry.info.rawBytes) raw = checkedLayout(entry.info.rawBytes, raw)
    this.raw = raw
    this.resetCache()
    this.other.clear()
    this.warp = undefined
    const issues = [...entry.info.issues]
    if (recording?.missing) issues.push(`采集缺少 ${recording.missing} 行，保留空位`)
    const presets = await this.detect(entry.slots)
    const pages =
      !raw && !presets && entry.slots.length === 1 ? await tiffPages(entry.slots[0]) : undefined
    if (pages) {
      check(
        !entry.annotation || pages.slots.length === 1,
        '参考掩膜需要可整张读取的单页图像，请分别打开',
      )
      check(!pages.streamLines || solo == null, '按行分段的 TIFF 不支持单独打开一帧')
      entry = { ...entry, info: { ...entry.info, frames: pages.pages }, slots: pages.slots }
    }
    const isLR = presets === 'out' || presets === 'in'
    const start = presets === 'in' ? 52 : 32,
      end = presets === 'in' ? 152 : 133
    const crop =
      isLR && solo == null && !full && entry.slots.some(s => s.number < start || s.number > end)
    const chosen = entry.slots.filter(s =>
      solo != null ? s.number === solo : !crop || (s.number >= start && s.number <= end),
    )
    let slots = chosen
      .map(s => {
        const copy = { ...s }
        if (crop && presets === 'out' && s.number === 133) delete copy.image
        return copy
      })
      .filter(s => s.image || s.height || s.x)
    check(slots.length, '该范围没有可用的帧')
    let streamLines: number | undefined = pages?.streamLines
    const usedFiles = slots.reduce(
      (n, s) => n + Number(!!s.image) + Number(!!s.height) + Number(!!s.x),
      0,
    )
    if (raw?.fields) check(usedFiles === slots.length, 'RAW 行记录仅支持每帧一个文件')
    if (raw && usedFiles === 1) {
      const s = slots[0],
        source = (s.image ?? s.height ?? s.x)!
      const stream = streamSlots(source, raw)
      if (stream) {
        this.raw = stream.layout
        slots = stream.slots
        streamLines = stream.lines
      }
    }
    const asScalar =
      interpret ?? (raw && (streamLines || usedFiles === slots.length) ? raw.mode : undefined)
    if (asScalar && !presets && slots.every(s => !s.x && !!s.image !== !!s.height)) {
      slots = slots.map(s => ({ number: s.number, [asScalar]: s.image ?? s.height }))
    }
    const base: Options = {
      scan: (!streamLines && slots.length > 1) || !!presets || !!recording,
      reverse: presets === 'in',
      offset: 0,
      pitch: presets === 'demo' ? 1.25 : presets ? 0.25 : 1,
      step: 1,
      palette: 'lagoon',
      shade: true,
      missing: null,
      floor: null,
      ceiling: null,
    }
    const firstSlot = slots[0]
    let first = firstSlot.number,
      last = slots.at(-1)!.number
    const common = {
      ...entry.info,
      raw,
      reference: this.reference,
      strip: this.strip,
      gauge: this.gauge,
      issues,
      presets,
      defaults: base,
      first,
      last,
      paired: false,
      axis: false,
      listed: entry.slots.map(describe),
      gaps: 0,
      solo,
      textMode: mode,
      cropped: crop,
      recording,
      usedFiles:
        (recording ? 1 : (pages?.files ?? usedFiles)) +
        Number(!!entry.timing) +
        Number(!!entry.annotation),
      streamLines,
      tiffPages: pages?.pages,
    }
    this.points = undefined
    const startup = new Map<number, Decoded>()
    const firstUsable = async (channel: Channel) => {
      let lastFailure: unknown
      for (const s of slots) {
        const file = s[channel]
        if (!file) continue
        try {
          startup.set(file.key, await this.get(file))
          return file
        } catch (e) {
          if (slots.length === 1) throw e
          lastFailure = e
          delete s[channel]
          if (issues.length < 5) issues.push('无法解码 ' + leaf(file.path) + '，已留空')
        }
      }
      if (lastFailure && !slots.some(s => s.image || s.height)) throw lastFailure
    }
    const firstImage = await firstUsable('image')
    const firstHeight = await firstUsable('height')
    if (entry.motion && entry.cut) {
      const motion = await entry.motion()
      entry = { ...entry, cut: { ...entry.cut, motion } }
      if (motion.missed) {
        for (const a of startup.values()) {
          check(a.kind === 'raster' && a.absent, '等距图缺少空行标记')
          for (let i = 0; i < motion.line.length; i++)
            if (Number.isNaN(motion.line[i])) {
              check(
                a.absent.subarray(i * a.width, (i + 1) * a.width).every(Boolean),
                '等距图在未匹配行含有数据',
              )
            }
        }
      }
    }
    const primary = firstImage ?? firstHeight ?? firstSlot.x
    check(primary, '缺少可读取的通道')
    const parsed = startup.get(primary.key) ?? (await this.get(primary))
    if (parsed.note) issues.push(parsed.note)
    const mapIssue = 'XYZ 坐标图需要三通道浮点 TIFF、NPY 或有序 PCD'
    if (parsed.kind === 'points') {
      check(!mapMode(mode), mapIssue)
      this.points = parsed
      this.slots.clear()
      if (parsed.intensity)
        base.intensity = scaleFor(
          {
            kind: 'raster',
            data: parsed.intensity,
            width: parsed.intensity.length,
            height: 1,
            channels: 1,
            mode: 'image',
            format: 'I',
          },
          'image',
          false,
          null,
        )
      if (parsed.rejected) issues.push(`已跳过 ${parsed.rejected.toLocaleString()} 个无效点`)
      return (this.active = {
        ...common,
        kind: 'points',
        cols: 0,
        rows: 0,
        totalPoints: parsed.xyz.length / 3,
        ...(parsed.organized && { organized: parsed.organized, canMap: true }),
        pointOffset: parsed.pointOffset,
        ...(parsed.sourceIds && { pointRecords: parsed.total }),
        ...(parsed.trace && { encoderScan: true, pathScale: { xyz: 1 } }),
        hasColors: !!parsed.rgb,
        dropped: parsed.rejected,
        faces: parsed.mesh?.faces.length ? parsed.mesh.faces.length / 3 : undefined,
        derived: !!parsed.mesh?.edits,
        format: parsed.format,
      })
    }
    const { width: cols, height: rows } = parsed
    let other: Dataset['other'], otherId: number | undefined, otherHeight: boolean | undefined
    if (
      isLR &&
      this.calibration &&
      solo == null &&
      !full &&
      firstImage &&
      cols === 4096 &&
      rows === 950
    ) {
      const want = presets === 'out' ? 'in' : 'out'
      for (const candidate of this.entries) {
        if (
          candidate === entry ||
          !candidate.slots.some(s => s.image && this.signatures[leaf(s.image.path)]?.[0] === want)
        )
          continue
        if ((await this.detect(candidate.slots)) !== want) continue
        const peer = candidate.slots.filter(
          s => s.image && this.signatures[leaf(s.image.path)]?.[0] === want,
        )
        if (!peer.length) continue
        this.warp = new Registration(this.calibration)
        for (const s of peer) this.other.set(s.number, s.image!)
        const overlaps = slots.some(s =>
          this.other.has(this.warp!.match(want === 'in' ? 'out' : 'in', s.number, 475, 0).frame),
        )
        if (overlaps) {
          other = want
          otherId = candidate.info.id
          otherHeight = peer.some(p => p.height && p.x)
          break
        }
        this.other.clear()
        this.warp = undefined
      }
    }
    if (
      !firstHeight &&
      (!firstImage ||
        parsed.coordinates ||
        parsed.embeddedImage ||
        (!asScalar && !entry.explicit && parsed.mode === 'height'))
    ) {
      for (const s of slots) {
        s.height = s.image ?? s.x
        delete s.image
        delete s.x
      }
    }
    // Paired channels in a PCD or scan table share one file and decode cache.
    if (parsed.embeddedImage) for (const s of slots) s.image = s.height
    const image = parsed.embeddedImage ?? parsed
    const hasImage = slots.some(s => s.image)
    const hasHeight = slots.some(s => s.height)
    const paired = slots.some(s => s.height && s.x)
    check(hasImage || hasHeight, '缺少灰度或高度通道')
    if (hasHeight && hasImage && isLR && solo == null && presets === 'out') {
      base.offset = 795
      if (last === 133 && !slots.at(-1)!.image && first < 133) last = 132
    }
    this.slots = new Map(slots.map(s => [s.number, s]))
    if (hasImage) base.image = scaleFor(image, 'image', !!presets, null)
    let axis = false,
      coordinates: Dataset['coordinates']
    if (hasHeight) {
      const height = firstHeight && firstHeight !== primary ? startup.get(firstHeight.key)! : parsed
      if (firstHeight?.mapRole === 'xyz')
        check(
          height.kind === 'raster' && height.coordinates,
          '需要三通道浮点 XYZ 坐标图，请核对同名图像',
        )
      check(height.kind === 'raster' && height.channels === 1, '高度通道需要单通道数值图')
      check(height.width === cols && height.height === rows, '灰度与高度尺寸不同，请分别打开')
      if (height.note && height !== parsed) issues.push(height.note)
      base.missing = entry.cut ? entry.cut.settings.missing : presets ? -1 : (height.invalid ?? null)
      if (presets) {
        base.floor = 950
        base.ceiling = 1650
      }
      base.height = scaleFor(height, 'height', !!presets, base.missing)
      if (this.reference) Object.assign(base.height, { low: 0, high: 110, min: 0, max: 110 })
      if (this.strip) Object.assign(base.height, { low: 15, high: 92, min: 15, max: 92 })
      axis = !!height.axis
      coordinates = height.coordinates
      check(!coordinates || !paired, 'XYZ 坐标图不能与独立 X 通道混用')
      if (paired) {
        const x = await firstUsable('x')
        if (x) {
          const coord = startup.get(x.key)!
          check(
            coord.kind === 'raster' &&
              coord.channels === 1 &&
              coord.width === cols &&
              coord.height === rows,
            'X 与高度通道的尺寸不符',
          )
        }
      }
    }
    check(!mapMode(mode) || coordinates, mapIssue)
    const gaps = last - first + 1 - slots.filter(s => s.number <= last).length
    const absent = slots.filter(s => s.number <= last && hasImage && !s.image).length
    const lost = slots.filter(s => s.number <= last && hasHeight && !s.height).length
    const missingX = slots.filter(s => s.height && !s.x).length
    if (gaps) issues.push(`缺少 ${gaps} 帧，保留空位`)
    if (absent) issues.push(`${absent} 帧缺少图像`)
    if (lost) issues.push(`${lost} 帧缺少高度数据`)
    if (paired && missingX) issues.push(`${missingX} 帧缺少 X，仅显示 R 原值，不计入统计和点云`)
    if (presets === 'out' && base.offset && !this.slots.get(last + 1)?.height)
      issues.push('缺少尾帧，末端 795 行没有对应的 R')
    if (rows === 1 && first === last) base.scan = false
    if (entry.cut) Object.assign(base, entry.cut.settings)
    const kind =
      rows === 1 && first === last && hasHeight
        ? 'profile'
        : slots.length > 1 || presets === 'demo'
          ? 'sequence'
          : hasHeight
            ? 'height'
            : 'image'
    const listed = (streamLines ? slots : entry.slots).map(s => {
      const row = this.slots.get(s.number)
      return describe(row ?? s)
    })
    const canReinterpret =
      !recording &&
      !entry.cut &&
      !coordinates &&
      parsed.channels === 1 &&
      !presets &&
      !entry.info.rawBytes &&
      !entry.info.text &&
      !paired &&
      hasImage !== hasHeight &&
      kind !== 'profile'
    return (this.active = {
      ...common,
      cut: entry.cut,
      pathScale: parsed.transect?.scale,
      cols,
      rows,
      first,
      last,
      kind,
      paired,
      axis,
      gaps,
      listed,
      other,
      otherId,
      otherHeight,
      linearGray: hasImage && !parsed.organized && image.channels === 1 && !image.inverted,
      imageWhite: hasImage ? whiteOf(image) : undefined,
      format: coordinates && hasImage ? image.format + ' + XYZ' : parsed.format,
      organized: parsed.organized,
      embedded:
        image.acquisition &&
        (image.acquisition.clock || image.acquisition.encoder || image.acquisition.counter)
          ? {
              clock: !!image.acquisition.clock,
              encoder: !!image.acquisition.encoder,
              counter: !!image.acquisition.counter,
              ...(image.clockUs ? { us: true } : {}),
            }
          : undefined,
      canReinterpret,
      coordinates,
      canMap:
        !entry.cut && !entry.info.text && (coordinates !== undefined || (canMap(parsed) && !hasHeight)),
      ordinate: hasImage && coordinates ? undefined : parsed.ordinate,
      record: parsed.record,
      name: isLR && passAlias(common.name) ? presets.toUpperCase() : common.name,
    })
  }
  sourceChannel(frame: number, file: RecordFile) {
    const slot = this.slots.get(frame)
    return (['image', 'height', 'x'] as const).find(ch => slot?.[ch] === file)
  }
  async layer(frame: number, channel: Channel): Promise<Raster | undefined> {
    const file = this.slots.get(frame)?.[channel]
    if (!file) return
    const decoded = await this.get(file)
    const raster =
      channel === 'image' && decoded.kind === 'raster' ? (decoded.embeddedImage ?? decoded) : decoded
    const ds = this.active
    const expected = rowsForFrame(ds, frame)
    check(
      raster.kind === 'raster' && raster.width === ds.cols && raster.height === expected,
      '第 ' + frame + ' 帧尺寸与首帧不一致',
    )
    if (channel !== 'image') check(raster.channels === 1, '第 ' + frame + ' 帧缺少单通道数值')
    if (channel === 'height')
      check(raster.coordinates === ds.coordinates, '第 ' + frame + ' 帧的 XYZ 布局与首帧不一致')
    return raster
  }
  match(frame: number, row: number, col: number) {
    const source = this.active.presets
    check(
      (source === 'in' || source === 'out') && this.warp && this.active.other,
      '未找到可对照的车侧采集',
    )
    return this.warp.match(source, frame, row, col)
  }
  private async peer(frame: number) {
    const source = this.other.get(frame)
    if (!source) return
    const r = await this.get(source)
    check(
      r.kind === 'raster' &&
        r.channels === 1 &&
        r.height === this.active.rows &&
        r.width === this.active.cols,
      '对应灰度帧格式不符',
    )
    return r
  }
  async registered(frame: number): Promise<Raster> {
    const { cols: width, rows: height } = this.active
    const data = new Uint16Array(width * height)
    // A separate sentinel keeps unmatched rows distinct from genuine black pixels.
    data.fill(256)
    let active = -1,
      source: Raster | undefined
    for (let i = 0; i < height; i++) {
      const q = this.match(frame, i, 0)
      if (q.frame !== active) {
        active = q.frame
        source = await this.peer(active)
      }
      if (!source) continue
      const start = q.row * width + Math.max(0, q.col),
        end = (q.row + 1) * width + Math.min(q.col, 0)
      if (start < end) data.set(source.data.subarray(start, end), i * width + Math.max(0, -q.col))
    }
    return {
      kind: 'raster',
      width,
      height,
      channels: 1,
      mode: 'image',
      format: 'BMP',
      data,
      invalid: 256,
    }
  }
  async probe(at: Location, options: Options, compare = false) {
    const { line, col } = at,
      ds = this.active
    const { frame, row } = sourceAt(ds, line)
    const { frame: depthFrame, row: depthRow } = sourceAt(ds, line, options.offset)
    const a = await this.layer(frame, 'image'),
      r = compare ? undefined : await this.layer(depthFrame, 'height'),
      x = r && (await this.layer(depthFrame, 'x'))
    const other = compare ? this.match(frame, row, col) : undefined
    if (other && other.col >= 0 && other.col < ds.cols) {
      const source = await this.peer(other.frame)
      if (source) other.value = source.data[other.row * ds.cols + other.col]
    }
    const k = depthRow * ds.cols + col
    const meta = r?.acquisition ?? a?.acquisition
    const sensorRow = r?.acquisition ? depthRow : row
    const record = recordAt(ds, line),
      depth = recordAt(ds, line, options.offset)
    const imageIndex = row * ds.cols + col
    const heightFlags = r
      ? rejectionAt(r, x, k, options, ds)
      : !compare && options.height
        ? rejection.absent
        : undefined
    return {
      line,
      col,
      ...record,
      depthFrame: depth.frame,
      depthRow: depth.row,
      sensor: meta
        ? {
            counter: meta.counter?.[sensorRow],
            clock: meta.clock?.[sensorRow],
            encoder: meta.encoder?.[sensorRow],
          }
        : undefined,
      other,
      image: a ? rawPixel(a, imageIndex) : undefined,
      rawImage: a?.flat?.raw[imageIndex],
      imageFlags: a ? imageFlag(a, imageIndex) : options.image ? rejection.absent : undefined,
      heightFlags,
      value: r ? channelAt(r, k) : undefined,
      x: x ? channelAt(x, k) : r && axisX(r, k, col),
      y: r?.worldY?.[k],
      valid: heightFlags === 0,
    }
  }
  async section(line: number, channel: Scalar, settings: Options): Promise<Section> {
    const ds = this.active
    check(line >= 0 && line < lineCount(ds), '扫描行在数据范围外')
    const { frame, row } = sourceAt(ds, line, channel === 'height' ? settings.offset : 0)
    const r = await this.layer(frame, channel)
    check(r, '该行没有可用的' + (channel === 'height' ? '高度' : '图像') + '数据')
    const x = channel === 'height' ? await this.layer(frame, 'x') : undefined
    const section = {
      line,
      channel,
      values: new Float64Array(ds.cols),
      valid: new Uint8Array(ds.cols),
      x: x || r.axis ? new Float64Array(ds.cols) : undefined,
      ...(r.worldY && { y: r.worldY.slice(row * ds.cols, (row + 1) * ds.cols) }),
    }
    readSection(ds, settings, r, x, row, 0, section)
    if (r.transect) {
      const { a, b, frame, row, sourceX } = r.transect
      return {
        ...section,
        path: { a, b, frame: frame.slice(), row: row.slice(), sourceX: sourceX?.slice() },
      }
    }
    return section
  }
}

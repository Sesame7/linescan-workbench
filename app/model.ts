declare const __WORKBENCH_VERSION__: string
export const version = typeof __WORKBENCH_VERSION__ === 'string' ? __WORKBENCH_VERSION__ : 'development'

/** All source coordinates are zero based. Frame IDs keep the original numbering. */
export type Samples =
  | Uint8Array
  | Uint8ClampedArray
  | Uint16Array
  | Uint32Array
  | Int8Array
  | Int16Array
  | Int32Array
  | Float32Array
  | Float64Array
export type Scalar = 'image' | 'height'
export type View = Scalar | 'compare' | 'cloud' | 'passes'
export type Palette = 'lagoon' | 'heat' | 'mono'
export type MapMode = 'map' | 'map0'
export type PointGrid = { width: number; height: number }
export const textModes = ['auto', 'matrix', 'xz', 'xyz', 'xyzi', 'map', 'map0'] as const
export type TextMode = (typeof textModes)[number]
export type Kind = 'sequence' | 'image' | 'height' | 'points' | 'table' | 'profile'
export const rejection = { absent: 1, invalid: 2, x: 4, missing: 8, range: 16 } as const
export interface Raster {
  /** Grid geometry and a registered image can arrive together in a PCD or scan table. */
  organized?: PointGrid
  embeddedImage?: Raster
  flat?: { raw: Float64Array; rawFlags: Uint8Array; bias: Float64Array; gain: Float64Array }
  clockUs?: boolean
  transect?: import('./transect.ts').SavedPath
  /** Row-level metadata, preserving the device clock's original units. */
  acquisition?: { counter?: Float64Array; clock?: Float64Array; encoder?: Float64Array }
  kind: 'raster'
  width: number
  height: number
  data: Samples
  // Pixel interleave for color images. Intensities and X/Z are separate scalar buffers.
  channels: number
  mode: Scalar
  format: string
  /** X may be shared across rows (width values) or measured per pixel. */
  axis?: Float64Array
  /** A measured Y map always has a matching per-pixel X map. */
  worldY?: Float64Array
  coordinates?: MapMode
  mask?: Uint8Array
  absent?: Uint8Array
  alphaMax?: number
  ordinate?: 'gray' | 'range' | 'z' | 'coverage' | 'mean'
  record?: { frame: number; row: number; scanLine: number }
  invalid?: number
  inverted?: boolean
  /** Explicit grayscale maximum in a source header, e.g. PGM maxval. */
  white?: number
  note?: string
}
export interface Points {
  organized?: PointGrid
  intensity?: Uint16Array | Float64Array
  /** Local record numbers when a binary page contains invalid coordinates. */
  sourceIds?: Uint32Array
  trace?: import('./scan-vertices.ts').ScanTrace
  pointOffset?: number
  mesh?: Triangles
  kind: 'points'
  xyz: Float64Array
  rgb?: Uint8Array
  format: string
  total: number
  rejected: number
  note?: string
}
export type Decoded = Raster | Points
export function measuredZ(p: Points, i: number) {
  const edits = p.mesh?.edits
  return edits ? (edits.codes[i] === 2 ? NaN : edits.raw[i]) : p.xyz[i * 3 + 2]
}
export type Input = { path: string; file: File }
export interface Group {
  /** Container size can differ from the uncompressed channel byte count. */
  containerBytes?: number
  pointPage?: { file: number; first: number; count: number; total: number }
  /** Built-in specimen label only. Names and captions remain portable keys. */
  displayName?: string
  /** A relative label to distinguish identical filenames in different directories. */
  caption?: string
  annotation?: string
  timing?: string
  rawBytes?: number
  id: number
  name: string
  path: string
  kind: Kind
  size: number
  files: number
  frames: number
  text: boolean
  array?: boolean
  issues: string[]
}
export const leaf = (path: string) => path.split('/').at(-1)!
export const groupLabel = (g: Group) => g.caption ?? g.name
export const displayName = (g: Group) => g.displayName ?? groupLabel(g)
export function relativeNames(groups: Group[], sep: string) {
  const paths = groups.map(g => g.path.split('/').filter(Boolean))
  let common = 0
  while (paths[0]?.[common] && paths.every(p => p[common] === paths[0][common])) common++
  return groups.map((g, i) => [...paths[i].slice(common), g.name].join(sep))
}
export const passAlias = (name: string) =>
  /^(?:\d+_\d+_\d+_\d+-)?(in|out)$/i.exec(name)?.[1].toUpperCase()
export interface Index {
  groups: Group[]
  skipped: number
  total: number
  notes: string[]
}
export interface Frame {
  number: number
  image?: string
  height?: string
  x?: string
}
export interface Stretch {
  min: number
  max: number
  low: number
  high: number
  gamma: number
  type: string
  rgb: boolean
}
export interface Limits {
  floor: number | null
  ceiling: number | null
  missing: number | null
}
export interface Options extends Limits {
  reverse: boolean
  scan: boolean
  offset: number
  pitch: number
  step: number
  palette: Palette
  shade: boolean
  image?: Stretch
  height?: Stretch
  intensity?: Stretch
}
export interface Dataset extends Group {
  pointRecords?: number
  coordinates?: MapMode
  canMap?: boolean
  organized?: PointGrid
  encoderScan?: boolean
  imageWhite?: number
  linearGray?: boolean
  pointOffset?: number
  pathScale?: import('./scale.ts').Scale
  cut?: import('./cut.ts').Cut
  embedded?: { clock: boolean; encoder: boolean; counter: boolean; us?: boolean }
  recording?: {
    first: number
    end: number
    missing: number
    simulated?: import('./line-stream.ts').Simulated
  }
  raw?: import('./raw.ts').Layout
  reference?: boolean
  strip?: boolean
  gauge?: boolean
  streamLines?: number
  tiffPages?: number
  usedFiles?: number
  /** width across the sensor, rows per frame */
  cols: number
  rows: number
  first: number
  last: number
  listed: Frame[]
  presets: 'out' | 'in' | 'demo' | ''
  defaults: Options
  paired: boolean
  axis: boolean
  totalPoints?: number
  hasColors?: boolean
  faces?: number
  derived?: boolean
  dropped?: number
  format: string
  gaps: number
  cropped?: boolean
  solo?: number
  textMode?: TextMode
  canReinterpret?: boolean
  ordinate?: Raster['ordinate']
  record?: Raster['record']
  other?: 'out' | 'in'
  otherId?: number
  otherHeight?: boolean
}
export interface Location {
  line: number
  col: number
}
export interface Bounds {
  left: number
  right: number
  top: number
  bottom: number
}
export interface Probe extends Location {
  imageFlags?: number
  heightFlags?: number
  y?: number
  rawImage?: number
  sensor?: { counter?: number; clock?: number; encoder?: number }
  frame: number
  row: number
  depthFrame: number
  depthRow: number
  image?: number[]
  value?: number
  x?: number
  valid?: boolean
  other?: { frame: number; row: number; col: number; value?: number }
}
export interface Section {
  y?: Float64Array
  path?: import('./transect.ts').Transect
  line: number
  channel: Scalar
  values: Float64Array
  x?: Float64Array
  valid: Uint8Array
}
export interface Region {
  box: Bounds
  channel: Scalar
  along: boolean
  reversed: boolean
  data: Float64Array
  counts: Uint32Array
  min: number
  max: number
  mean: number
  deviation: number
  total: number
  valid: number
}
export interface TileJob {
  frame: number
  channel: Scalar
  bin: number
  thumbnail?: boolean
  other?: boolean
  clip?: Bounds
}
export interface Triangles {
  faces: Uint32Array
  /** Vertex provenance. 0 measured, 1 smoothed, 2 inferred. */
  edits?: { codes: Uint8Array; raw: Float64Array; smoothed: number; filled: number }
  recipe?: import('./mesh.ts').MeshOptions & {
    usedJump: number
    gap: number
    maxX: number | null
    maxY?: number
  }
}
export interface Cloud {
  intensity?: Points['intensity']
  trace?: import('./scan-vertices.ts').ScanTrace
  /** First record of a paged point file (zero based). */
  pointOffset?: number
  mesh?: Triangles
  // Triples are in source units, giving stable readouts even for large world coordinates.
  xyz: Float64Array
  rgb?: Uint8Array
  light?: Uint8Array
  origin?: Uint32Array
  /** Local ID before display filtering. Paged clouds count invalid slots too. */
  sourceIds?: Uint32Array
  texture?: { samples: Float64Array; channels: number; inverted: boolean; unmatched: number }
  step: number
  total: number
  low: number
  high: number
  sampled: number
}
/** Map a display pick back to the source point. Computational arrays remain local to a page. */
export function inputPoint(c: Pick<Cloud, 'sourceIds' | 'pointOffset'>, index: number) {
  return (c.pointOffset ?? 0) + (c.sourceIds?.[index] ?? index)
}
/** Reverse a stored record number, including holes and 64-bit page offsets. */
export function localPoint(p: Pick<Points, 'pointOffset' | 'sourceIds' | 'xyz'>, id: number) {
  const key = id - (p.pointOffset ?? 0)
  const ids = p.sourceIds
  let i = key
  if (ids) {
    let lo = 0,
      hi = ids.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ids[mid] < key) lo = mid + 1
      else hi = mid
    }
    i = ids[lo] === key ? lo : -1
  }
  check(Number.isSafeInteger(i) && i >= 0 && 3 * i < p.xyz.length, '找不到对应的实测点')
  return i
}
export interface Methods {
  inventory: {
    args: import('./inventory.ts').InventoryJob
    result: Awaited<ReturnType<typeof import('./inventory.ts').inventory>>
  }
  identity: { args: Record<string, never>; result: string }
  packProject: { args: { project: Blob; groups: number[] }; result: Blob }
  unpackProject: { args: { file: File }; result: { project: Blob; index: Index } }
  flat: { args: import('./flat-field.ts').FlatJob; result: import('./flat-field.ts').FlatPreview }
  pairPreview: {
    args: { reference: string }
    result: Awaited<ReturnType<typeof import('./point-pair.ts').previewPair>>
  }
  register: {
    args: import('./registration.ts').RegisterJob
    result: import('./registration.ts').Registration
  }
  differenceFile: { args: import('./registration-output.ts').DifferenceFile; result: Blob }
  train: { args: { ids: number[] }; result: Awaited<ReturnType<typeof import('./training.ts').train>> }
  masks: { args: { all: boolean }; result: import('./masks.ts').Masks }
  evidence: { args: import('./notes.ts').Context; result: import('./notes.ts').Evidence }
  slice: { args: import('./slice.ts').SliceJob; result: import('./slice.ts').Slice }
  transect: { args: import('./transect.ts').TransectJob; result: Section }
  originals: { args: Record<string, never>; result: Blob }
  extract: { args: import('./extract.ts').ExtractJob; result: Blob }
  scanCSV: { args: import('./extract.ts').ExtractJob; result: Blob }
  pcd: { args: import('./pcd-output.ts').PCDJob; result: Blob }
  simulation: { args: import('./scenario.ts').Scenario; result: Blob }
  timing: { args: import('./timing.ts').TimingJob; result: import('./timing.ts').Timing }
  align: { args: import('./alignment.ts').AlignmentJob; result: import('./alignment.ts').Alignment }
  batch: { args: import('./suite.ts').BatchJob; result: import('./suite.ts').BatchGroup }
  regenerate: {
    args: { args: import('./suite.ts').Choice; plan: import('./plan.ts').Plan }
    result: File
  }
  surface: { args: import('./surface.ts').SurfaceJob; result: import('./surface.ts').Surface }
  learnFeature: { args: import('./feature.ts').WindowJob; result: import('./matcher.ts').Template }
  locateFeatures: { args: import('./feature.ts').FeatureJob; result: import('./feature.ts').PartsFound }
  laser: { args: import('./laser.ts').LaserJob; result: import('./laser.ts').LaserResult }
  fitLaser: {
    args: import('./laser-standard.ts').StandardJob
    result: import('./laser-standard.ts').StandardResult
  }
  refine: {
    args: import('./refinement.ts').RefineJob
    result: import('./refinement.ts').Refinement
  }
  sweep: {
    args: import('./series.ts').SweepJob
    result: import('./series.ts').Series
  }
  contourReference: {
    args: { box: Bounds; settings: Options }
    result: import('./contour.ts').Contour
  }
  process: {
    args: import('./processing.ts').Job
    result: import('./processing.ts').Processed
  }
  plane: {
    args: { settings: Options; box: Bounds; axes: import('./scale.ts').Axes }
    result: import('./geometry.ts').PlaneResult
  }
  inspect: {
    args: { settings: Options; criteria: import('./inspection.ts').Criteria }
    result: import('./inspection.ts').Report
  }
  index: {
    args: { items: Input[]; demo?: boolean; reference?: boolean; gauge?: boolean; strip?: boolean }
    result: Index
  }
  rawPreview: {
    args: { id: number; layout: import('./raw.ts').Layout }
    result: import('./raw.ts').RawPreview | undefined
  }
  open: {
    args: {
      id: number
      mode?: TextMode
      solo?: number
      full?: boolean
      raw?: import('./raw.ts').Layout
      interpret?: Scalar
      verifyNote?: import('./notes.ts').Note
      verifyProject?: string
      locatePoint?: number
    }
    result: Dataset & { locatedPoint?: PointReading }
  }
  readings: { args: { ids: number[] }; result: PointReading[] }
  tile: { args: { job: TileJob; settings: Options }; result: ImageBitmap }
  section: { args: { line: number; channel: Scalar; settings: Options }; result: Section }
  region: {
    args: {
      box: Bounds
      channel: Scalar
      settings: Options
      sampleBand: boolean
      byLine?: boolean
      along?: boolean
    }
    result: Region
  }
  probe: { args: { at: Location; settings: Options; other?: boolean }; result: Probe }
  cloud: {
    args: { area: Bounds; settings: Options; mesh?: import('./mesh.ts').MeshOptions }
    result: Cloud
  }
}
export type Task = keyof Methods
export type RequestMessage<K extends Task = Task> = {
  [P in K]: { id: number; kind: P; args: Methods[P]['args'] }
}[K]

export function lineCount(ds: Dataset) {
  return ds.streamLines ?? (ds.last - ds.first + 1) * ds.rows
}
export function recordAt(ds: Dataset, line: number, lag = 0) {
  return ds.streamLines ? { frame: 1, row: line + lag } : sourceAt(ds, line, lag)
}
export function sourceAt(ds: Dataset, line: number, lag = 0) {
  if (ds.streamLines && line + lag >= ds.streamLines) {
    const extra = line + lag - ds.streamLines
    return { frame: ds.last + 1 + Math.floor(extra / ds.rows), row: extra % ds.rows }
  }
  const index = Math.floor((line + lag) / ds.rows)
  return { frame: index + ds.first, row: line + lag - index * ds.rows }
}
export function rowsForFrame(ds: Dataset, frame: number) {
  return ds.streamLines && frame === ds.last ? ds.streamLines - (frame - ds.first) * ds.rows : ds.rows
}
export function rangeOK(value: number, opts: Limits) {
  return (
    Number.isFinite(value) &&
    value !== opts.missing &&
    (opts.floor === null || value >= opts.floor) &&
    (opts.ceiling === null || value <= opts.ceiling)
  )
}
export interface PointReading {
  id: number
  xyz: [number, number, number]
  intensity?: number
  acquisition?: import('./provenance.ts').Acquisition
}
export function readPoint(p: Points | undefined, id: number): PointReading {
  check(p, '需要独立点云')
  const i = localPoint(p, id)
  const z = measuredZ(p, i)
  check(Number.isFinite(z), '该点没有原始测量值')
  return {
    id,
    xyz: [p.xyz[3 * i], p.xyz[3 * i + 1], z],
    ...(p.intensity && { intensity: p.intensity[i] }),
  }
}
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}
export function message(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}
export const MAX_FILE = 256 * 1024 * 1024
export const MAX_PROJECT = 28 * 1024 * 1024
export const projectArchive = /\.lsw-project\.zip$/i
export const MAX_SAMPLES = 64 * 1024 * 1024
export const MAX_POINTS = 6_000_000
export function shape(width: number, height: number, channels = 1) {
  check(
    Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0,
    '图像尺寸无效',
  )
  check(
    width * height * channels <= MAX_SAMPLES && width <= 1_000_000 && height <= 1_000_000,
    '单幅图过大，请分段打开',
  )
}
export function mono(
  data: Samples,
  width: number,
  height: number,
  format: string,
  mode: Scalar = 'height',
): Raster {
  shape(width, height)
  check(data.length === width * height, '数据长度与尺寸不符')
  return { kind: 'raster', data, width, height, channels: 1, format, mode }
}
export function quantiles(values: number[], a = 0.012, b = 0.988) {
  if (!values.length) return { min: 0, max: 1, low: 0, high: 1 }
  values.sort((x, y) => x - y)
  const min = values[0],
    max = values[values.length - 1]
  let low = values[Math.floor((values.length - 1) * a)],
    high = values[Math.ceil((values.length - 1) * b)]
  if (low === high) {
    low = min
    high = max
  }
  if (low === high) {
    low -= 0.5
    high += 0.5
  }
  return { min, max, low, high }
}
export class LRU<T> {
  private limit: number
  private bytes = 0
  private entries = new Map<string, { item: T; size: number }>()
  private dispose?: (item: T) => void
  constructor(limit: number, dispose?: (item: T) => void) {
    this.limit = limit
    this.dispose = dispose
  }
  get(key: string) {
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
    return entry?.item
  }
  has(key: string) {
    return this.entries.has(key)
  }
  set(key: string, item: T, size: number) {
    this.remove(key)
    while (this.entries.size && this.bytes + size > this.limit)
      this.remove(this.entries.keys().next().value!)
    this.entries.set(key, { item, size })
    this.bytes += size
  }
  private remove(key: string) {
    const v = this.entries.get(key)
    if (v) {
      this.bytes -= v.size
      this.dispose?.(v.item)
      this.entries.delete(key)
    }
  }
  clear() {
    for (const key of this.entries.keys()) this.remove(key)
  }
}

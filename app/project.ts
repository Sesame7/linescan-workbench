import {
  check,
  lineCount,
  MAX_PROJECT as limit,
  groupLabel,
  passAlias,
  type Group,
  version,
  type Bounds,
  type Dataset,
  type Options,
  type View,
  type Stretch,
} from './model.ts'
import { checkedSettings, checkedScale, type Scale } from './scale.ts'
import { checkedNotes, choiceFor, validateOrigin, type Note, type Origin } from './notes.ts'
import { calibrationFile, type StandardBook } from './standard-file.ts'
import { checkedBox } from './window.ts'
import { checkedMesh, gridLimit, type MeshOptions } from './mesh.ts'
import { checkedCamera, type CameraView } from './camera.ts'
import { readPlan, type Plan } from './plan.ts'
import { unpack, type Suite } from './suite.ts'
import { checkedPlot, checkedRuler, type RulerState, type Plot } from './project-measure.ts'
import { readFlat, flatLimit, type FlatFile } from './flat-field.ts'

export const projectSchema = 'linescan-workbench/project-1'
const oversize = '工程文件超过 28 MiB'
const invalid = '工程文件无效或版本不兼容'
type Sample = 'demo' | 'strip' | 'reference' | 'gauge'
export const sampleOf = (ds: Dataset): Sample | undefined =>
  ds.presets === 'demo'
    ? 'demo'
    : ds.strip
      ? 'strip'
      : ds.reference
        ? 'reference'
        : ds.gauge
          ? 'gauge'
          : undefined
export interface PageView {
  line: number
  col: number
  zoom: number
  mix: 'split' | 'blend' | 'wipe'
  amount: number
}
export interface SceneView {
  area?: Bounds
  joint: boolean
  rgb: boolean
  intensity?: boolean
  mesh: boolean
  recipe: MeshOptions
  size: number
  camera: CameraView
}
export interface Project {
  schema: typeof projectSchema
  version: string
  source: Origin
  sample?: Sample
  digest: string
  settings: Options
  scale: Scale
  standards?: StandardBook
  mode: View
  grid?: PageView
  scene?: SceneView
  plot?: Plot
  ruler?: RulerState
  plan?: Plan
  batch?: Suite
  notes: Note[]
  flat?: { file: FlatFile; box: Bounds }
}
function stretch(s: Stretch | undefined, defaults?: Stretch) {
  check(!!s === !!defaults, '显示通道不匹配')
  if (!s || !defaults) return
  const { low, high, gamma } = s
  check(
    [low, high, gamma].every(Number.isFinite) && low < high && gamma >= 0.35 && gamma <= 3,
    '色阶参数无效',
  )
  return { ...defaults, low, high, gamma }
}
function display(ds: Dataset, q: Options): Options {
  const base = checkedSettings(q, ds)
  const { palette, shade } = q
  check(['lagoon', 'heat', 'mono'].includes(palette) && typeof shade === 'boolean', '显示参数无效')
  return {
    ...base,
    palette,
    shade,
    image: stretch(q.image, ds.defaults.image),
    height: stretch(q.height, ds.defaults.height),
    intensity: stretch(q.intensity ?? ds.defaults.intensity, ds.defaults.intensity),
  }
}
function page(q: PageView, ds: Dataset): PageView {
  check(q, '缺少二维视图')
  const { line, col, zoom, mix, amount } = q
  check(
    [line, col, zoom, amount].every(Number.isFinite) &&
      line >= 0 &&
      line <= lineCount(ds) &&
      col >= 0 &&
      col <= ds.cols &&
      zoom > 0 &&
      zoom < 1e15 &&
      amount >= 0 &&
      amount <= 1 &&
      ['split', 'blend', 'wipe'].includes(mix),
    '二维视图参数无效',
  )
  return { line, col, zoom, mix, amount }
}
function scene(q: SceneView, ds: Dataset): SceneView {
  check(q, '缺少三维视图')
  const { joint, rgb, mesh, size } = q
  const cloud = ds.kind === 'points'
  const intensity = q.intensity
  check(
    [joint, rgb, mesh].every(v => typeof v === 'boolean') &&
      (intensity === undefined ||
        intensity === false ||
        (intensity === true && !!ds.defaults.intensity && !rgb)) &&
      Number.isFinite(size) &&
      size >= 0.3 &&
      size <= 3 &&
      (cloud ? !joint && (!mesh || ds.faces) : ds.defaults.height && ds.kind !== 'profile'),
    '三维视图参数无效',
  )
  const area = cloud ? undefined : checkedBox(ds, q.area!, mesh ? gridLimit : Infinity)
  return {
    area,
    joint,
    rgb,
    ...(intensity && { intensity }),
    mesh,
    size,
    camera: checkedCamera(q.camera),
    recipe: checkedMesh(q.recipe),
  }
}

function header(q: Project) {
  check(
    q &&
      q.schema === projectSchema &&
      typeof q.version === 'string' &&
      typeof q.digest === 'string' &&
      /^[0-9a-f]{64}$/.test(q.digest),
    invalid,
  )
  const sample = q.sample
  check(sample === undefined || ['demo', 'strip', 'reference', 'gauge'].includes(sample), invalid)
  return { source: validateOrigin(q.source), digest: q.digest, sample }
}
export async function readProject(blob: Blob): Promise<Project> {
  check(blob.size <= limit, oversize)
  let q
  try {
    q = JSON.parse((await blob.text()).replace(/^\uFEFF/, ''))
  } catch {
    throw Error(invalid)
  }
  // Only the source selection is usable before the scan has been opened.
  // All remaining fields must pass checkedProject before the worker commits.
  return { ...q, ...header(q) }
}

export function checkedProject(q: Project, ds: Dataset): Project {
  const origin = header(q)
  check(
    origin.sample === sampleOf(ds) && origin.source.name === ds.name && origin.source.bytes === ds.size,
    '工程来源与当前数据不一致',
  )
  const { mode } = q
  const points = ds.kind === 'points'
  const possible = {
    image: !!ds.defaults.image,
    height: !!ds.defaults.height,
    compare: !!ds.defaults.height && !!ds.defaults.image,
    passes: !!ds.other,
    cloud: points || (!!ds.defaults.height && ds.kind !== 'profile'),
  }
  check(
    typeof mode === 'string' &&
      Object.hasOwn(possible, mode) &&
      possible[mode] &&
      (!points || mode === 'cloud'),
    '工程视图与数据不匹配',
  )
  const settings = display(ds, q.settings)
  const scale = checkedScale(q.scale, ds)
  const standards = q.standards !== undefined ? calibrationFile(ds, q.standards, scale).book : undefined
  const grid = points ? undefined : page(q.grid!, ds)
  const spatial = mode === 'cloud' ? scene(q.scene!, ds) : undefined
  const plot = q.plot !== undefined ? checkedPlot(q.plot, ds, mode) : undefined
  const ruler = q.ruler !== undefined ? checkedRuler(q.ruler, ds, mode, plot) : undefined
  const notes = checkedNotes(q.notes)
  const batch = q.batch !== undefined ? unpack(JSON.stringify(q.batch), ds) : undefined
  const plan = q.plan !== undefined ? readPlan(JSON.stringify(q.plan), ds) : undefined
  if (plan)
    check(
      JSON.stringify(plan.scale) === JSON.stringify(scale) &&
        JSON.stringify(plan.settings) === JSON.stringify(checkedSettings(settings, ds)),
      '当前任务与工程的标定或筛选条件不一致',
    )
  const flat =
    q.flat !== undefined
      ? { file: readFlat(JSON.stringify(q.flat.file), ds), box: checkedBox(ds, q.flat.box, flatLimit) }
      : undefined
  check(!spatial?.joint || plot?.kind === 'section', invalid)
  check(!ruler || (!plan && !flat && !spatial?.mesh), invalid)
  check(!flat || (!plot && !plan && (mode === 'image' || mode === 'compare')), invalid)
  return {
    schema: projectSchema,
    version,
    ...origin,
    settings,
    scale,
    standards,
    mode,
    grid,
    scene: spatial,
    plot,
    ruler,
    plan,
    batch,
    notes,
    flat,
  }
}

export function projectFile(value: Project) {
  const b = new Blob([JSON.stringify(value) + '\n'], { type: 'application/json' })
  check(b.size <= limit, oversize)
  return b
}

/** Include sources still referenced by rules, the pass view or reviewed
 * annotations. Embedded calibration coefficients and templates stand alone. */
export function linkedGroups(p: Project, groups: Group[], active: number) {
  const ids = new Set([active])
  const requireOne = (matches: Group[]) => {
    check(matches.length === 1, '未能唯一匹配工程所需的参考数据')
    ids.add(matches[0].id)
  }
  if (p.mode === 'passes') {
    const other = passAlias(p.source.name) === 'OUT' ? 'IN' : 'OUT'
    requireOne(groups.filter(g => passAlias(g.name) === other))
  }
  const plans = [p.plan, ...(p.batch?.tasks.map(t => t.plan) ?? [])]
  for (const plan of plans) {
    const a = plan?.action
    const name =
      a?.kind === 'register' ? a.spec.reference : a?.kind === 'surface' ? a.spec.peer?.name : undefined
    if (name) requireOne(groups.filter(g => groupLabel(g) === name))
  }
  const seen = new Set<string>()
  for (const { source } of p.notes) {
    const key = JSON.stringify(source)
    if (!seen.has(key)) ids.add(choiceFor(source, groups, '工程').id)
    seen.add(key)
  }
  return ids
}

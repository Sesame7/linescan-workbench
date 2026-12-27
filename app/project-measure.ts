import {
  check,
  lineCount,
  type Bounds,
  type Dataset,
  type Location,
  type Scalar,
  type View,
} from './model.ts'
import { checkedBox } from './window.ts'
import { sampleCount, type Segment } from './transect.ts'
import type { GeometryTool } from './dimensions.ts'
import type { ProfileTool } from './profile-tools.ts'

export type Tool = GeometryTool | ProfileTool
export const profileTools: ProfileTool[] = [
  'difference',
  'step',
  'groove',
  'extrema',
  'profileLine',
  'arc',
]
export const profiled = (key: Tool) => profileTools.includes(key as ProfileTool)
export const cloudTools: GeometryTool[] = ['space', 'angle', 'deltaZ', 'plane']
export const gridTools: GeometryTool[] = ['distance', 'angle', 'area', 'line', 'circle']
export const depthTools: GeometryTool[] = ['deltaZ', 'space', 'plane']
export type Plot =
  | { kind: 'region'; channel: Scalar; box: Bounds }
  | { kind: 'section'; channel: Scalar; line: number; path?: Segment }

type GridPin = Location & { channel: Scalar }
// A source-only pin may refer to an original point omitted from the display sample.
type CloudPin = { index?: number; source?: number; pixel?: Location }
export type RulerState =
  | { domain: 'grid'; tool: Tool; pins: GridPin[] }
  | { domain: 'profile'; tool: Tool; pins: number[] }
  | { domain: 'cloud'; tool: Tool; pins: CloudPin[] }

const valid = (value: number, n = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= 0 && value < n
const error = '工程中的测量位置无效'
function location(p: Location, ds: Dataset) {
  check(p && valid(p.line, lineCount(ds)) && valid(p.col, ds.cols), error)
  return { line: p.line, col: p.col }
}
export function checkedPlot(p: Plot, ds: Dataset, mode: View): Plot {
  check(
    p &&
      ds.kind !== 'points' &&
      mode !== 'passes' &&
      (p.channel === 'image' || p.channel === 'height') &&
      ds.defaults[p.channel],
    error,
  )
  const { channel, kind } = p
  if (kind === 'region') {
    check(ds.kind !== 'profile' && mode !== 'cloud', error)
    return { kind, channel, box: checkedBox(ds, p.box) }
  }
  check(kind === 'section' && valid(p.line, lineCount(ds)), error)
  const path =
    p.path === undefined ? undefined : { a: location(p.path.a, ds), b: location(p.path.b, ds) }
  if (path) {
    const n = sampleCount(path)
    check(ds.kind !== 'profile' && n >= 2 && n <= 1_000_000, error)
  }
  return { kind, channel, line: p.line, path }
}
export function checkedRuler(r: RulerState, ds: Dataset, mode: View, plot?: Plot): RulerState {
  check(r && Array.isArray(r.pins) && r.pins.length <= 256 && mode !== 'passes', error)
  const { domain, tool } = r
  const limit =
    tool === 'step'
      ? 4
      : tool === 'angle'
        ? 3
        : ['area', 'circle', 'line', 'plane'].includes(tool)
          ? 256
          : 2
  check(r.pins.length <= limit, error)
  if (domain === 'grid') {
    check(
      !plot &&
        mode !== 'cloud' &&
        ds.kind !== 'profile' &&
        (gridTools.includes(tool as GeometryTool) ||
          (ds.defaults.height && depthTools.includes(tool as GeometryTool))),
      error,
    )
    const pins = r.pins.map(p => {
      const { channel } = p
      check((channel === 'image' || channel === 'height') && ds.defaults[channel], error)
      return { ...location(p, ds), channel }
    })
    if (tool === 'plane') check(pins.length === 0 || pins.length === 2, error)
    return { domain, tool, pins }
  }
  if (domain === 'cloud') {
    check(mode === 'cloud' && !plot && cloudTools.includes(tool as GeometryTool), error)
    const pins = r.pins.map(p => {
      if (ds.kind === 'points') {
        check(
          (p.index === undefined || valid(p.index)) &&
            typeof p.source === 'number' &&
            valid(p.source - (ds.pointOffset ?? 0), ds.pointRecords ?? ds.totalPoints),
          error,
        )
        return { index: p.index, source: p.source }
      }
      check(p.index !== undefined && valid(p.index), error)
      return { index: p.index, pixel: location(p.pixel!, ds) }
    })
    return { domain, tool, pins }
  }
  check(domain === 'profile' && profiled(tool) && plot?.kind === 'section' && mode !== 'cloud', error)
  const n = plot.path ? sampleCount(plot.path) : ds.cols
  check(
    r.pins.every(i => valid(i, n)),
    error,
  )
  return { domain, tool, pins: r.pins.slice() }
}

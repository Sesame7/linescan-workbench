import { check, inputPoint, type Location, type Scalar } from './model.ts'
import type { Workspace } from './workspace.ts'
import type { Focus, Note } from './notes.ts'

function around(pins: Location[]) {
  const cols = pins.map(p => p.col),
    lines = pins.map(p => p.line)
  return {
    left: Math.min(...cols),
    top: Math.min(...lines),
    right: Math.max(...cols) + 1,
    bottom: Math.max(...lines) + 1,
  }
}

export function position(ws: Workspace): Focus | undefined {
  const { ds, ruler, measure, scene, grid } = ws
  const live = ruler.anchors
  check(live.length <= 128, '每条标注最多记录 128 个测量点')
  if (ds.kind === 'points') {
    const source = scene?.source,
      ids: number[] = []
    if (source)
      for (const mark of live) {
        if (mark.index == null) {
          if (mark.inputIndex !== undefined) ids.push(mark.inputIndex)
          continue
        }
        const i = scene.presentation?.ids[mark.index] ?? mark.index
        ids.push(inputPoint(source, i))
      }
    if (!ids.length && scene?.pinned) ids.push(scene.pinned.id)
    return { kind: 'cloud', ids }
  }
  if (!measure || !grid || ws.mode === 'passes') return
  const overlay = grid.overlays
  const channel: Scalar = measure.active ? measure.source : ws.mode === 'cloud' ? 'height' : grid.channel
  const pins: Location[] = []
  for (const { col, line } of live) if (col != null && line != null) pins.push({ col, line })
  const path = measure.path.segment
  if (measure.tool === 'section' && path) {
    const pair = [path.a, path.b]
    return { kind: 'path', channel, box: around(pair), pins: pair }
  }
  if (measure.tool === 'section' && overlay.line != null) {
    const top = overlay.line
    return { kind: 'row', channel, box: { left: 0, top, right: ds.cols, bottom: top + 1 }, pins }
  }
  if (pins.length)
    return {
      kind: 'pin',
      channel: live[0].channel === 'image' ? 'image' : 'height',
      box: around(pins),
      pins,
    }
  if (overlay.box) return { kind: 'box', channel, box: overlay.box, pins: [] }
  if (overlay.cursor) {
    const pair = [overlay.cursor]
    return { kind: 'pin', channel, box: around(pair), pins: pair }
  }
}
export function describeFocus(f: Focus) {
  if (f.kind === 'cloud') return f.ids.length ? f.ids.length + ' 个点' : '当前点云'
  const label = f.channel === 'image' ? '图像' : '高度'
  const { left, top, right, bottom } = f.box
  if (f.kind === 'row') return label + ' · 行 ' + top
  if (f.kind === 'path')
    return label + ' · ' + f.pins.map(p => '(' + p.col + ', ' + p.line + ')').join(' → ')
  if (f.kind === 'pin')
    return label + ' · ' + (f.pins.length > 1 ? f.pins.length + ' 个点' : `列 ${left} · 行 ${top}`)
  return `${label} · ${left}, ${top} · ${right - left} × ${bottom - top}`
}

/** Called only after the worker has verified the source and anchor and committed the selection. */
export function locateNote(ws: Workspace, note: Note) {
  const f = note.focus
  Object.assign(ws.settings, note.settings)
  ws.ruler.setScale(note.scale)
  ws.process.close()
  if (f.kind === 'cloud') {
    const scene = ws.scene!
    ws.apply()
    if (f.ids.length === 1) {
      void scene.lookup(f.ids[0])
    } else scene.notePoints = note.coordinates
    scene.drawMeasures()
    return
  }
  const grid = ws.grid!,
    m = ws.measure!
  const mode = ws.settings.height && ws.settings.image ? 'compare' : f.channel
  ws.setMode(mode)
  ws.apply()
  if (f.kind === 'row' || f.kind === 'path') {
    m.show('section')
    m.useSource(f.channel)
    if (f.kind === 'path') m.path.load({ a: f.pins[0], b: f.pins[1] })
    else grid.select(f.box.top)
  } else if (f.kind === 'box') {
    m.show('region')
    m.useSource(f.channel)
    m.box(f.box)
  }
  if (f.kind !== 'path') grid.overlays.pins = f.pins
  if (!m.single) grid.view.frameArea(f.box, 0.78, f.kind === 'pin' ? 40 : 3)
  grid.refresh()
}

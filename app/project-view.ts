import type { Workspace } from './workspace.ts'
import { originOf } from './notes.ts'
import { projectNotes, markNotesSaved } from './notes-ui.ts'
import { currentPlan, applyPlan } from './plan-ui.ts'
import { projectSuite, restoreSuite } from './batch-ui.ts'
import { projectSchema, checkedProject, projectFile, sampleOf, type Project } from './project.ts'
import type { Plot } from './project-measure.ts'
import { version } from './model.ts'
import { download } from './ui.ts'
import { projectDialog } from './project-dialog.ts'
import type { Progress } from './window.ts'

function currentPlot(ws: Workspace): Plot | undefined {
  const { measure: m, grid: g } = ws
  if (!m?.active || !g) return
  const channel = m.source
  if (m.tool === 'section')
    return {
      kind: 'section',
      channel,
      line: g.overlays.line ?? m.path.segment?.a.line ?? 0,
      path: m.path.segment,
    }
  if (g.overlays.box) return { kind: 'region', channel, box: g.overlays.box }
}

export async function saveProject(ws: Workspace, signal: AbortSignal, progress: Progress) {
  const { ds, settings, mode, grid: g, ruler: r } = ws
  const v = g?.view
  const grid =
    g && v
      ? { line: v.line, col: v.col, zoom: v.scale / v.fitScale, mix: g.mix, amount: g.amount }
      : undefined
  const scene = mode === 'cloud' ? ws.scene!.snapshot() : undefined
  const ruler = r.flatness ? undefined : r.snapshot()
  const plot = currentPlot(ws)
  const plan = !ruler && ws.hasCurrentPlan ? currentPlan(ws) : undefined
  const draft = checkedProject(
    {
      schema: projectSchema,
      version,
      source: originOf(ds, ws.args),
      sample: sampleOf(ds),
      digest: '0'.repeat(64),
      settings,
      scale: r.scaleValues,
      standards: r.standards.rows.length ? r.standards : undefined,
      mode,
      grid,
      scene,
      plot,
      ruler,
      plan,
      batch: projectSuite(ws),
      notes: projectNotes(ws),
      flat: ws.sync.flatJob,
    },
    ds,
  )
  const { groups } = await projectDialog(
    draft,
    'save',
    signal,
    draft.sample ? undefined : { groups: ws.index.groups, active: ds.id },
  )
  if (signal.aborted) return
  draft.digest = await ws.client.call('identity', {}, signal, progress)
  if (signal.aborted || ws.signal.aborted) return
  const project = projectFile(draft)
  const blob = groups
    ? await ws.client.call('packProject', { project, groups }, signal, progress)
    : project
  if (signal.aborted || ws.signal.aborted) return
  download(blob, ws.baseName + (groups ? '.lsw-project.zip' : '.lsw-project.json'))
  markNotesSaved(draft.notes)
}
export function restoreProject(ws: Workspace, p: Project) {
  const { grid: g, measure: m } = ws
  if (p.batch) restoreSuite(ws, p.batch)
  if (p.plan) {
    applyPlan(ws, p.plan)
    return
  }
  if (p.flat) ws.sync.restoreFlat(p.flat)
  if (g && p.grid) {
    const { line, col, zoom, mix, amount } = p.grid
    if (ws.mode === 'compare' || ws.mode === 'passes') g.composite(mix, amount)
    if (p.plot && m) {
      const a = p.plot
      m.show(a.kind)
      m.useSource(a.channel)
      if (a.kind === 'region') m.box(a.box)
      else if (a.path) m.path.load(a.path)
      else g.select(a.line)
    }
    const v = g.view
    v.zoomTo(zoom * v.fitScale)
    v.line = line
    v.col = col
    v.constrain()
    g.refresh()
  }
  if (p.ruler && p.ruler.domain !== 'cloud') ws.ruler.restore(p.ruler, p.plot)
  if (p.scene?.joint) void ws.scene!.show()
}

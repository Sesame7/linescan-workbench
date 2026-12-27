import type { Channel, Entry, FileRef, RecordFile } from './catalog.ts'
import type { Source } from './zip.ts'
import { type Engine, readRecord } from './data.ts'
import { check, groupLabel, lineCount, message, type Methods, type Raster } from './model.ts'
import { readTimingFile } from './timing.ts'
import { pace, type Progress } from './window.ts'
import { csvBlob, row } from './csv.ts'

export interface InventoryJob {
  verify: boolean
  current?: Pick<Methods['open']['args'], 'id' | 'mode' | 'raw' | 'interpret'>
}
const channels = ['image', 'height', 'x'] as const
type SourceRow = {
  role: string
  channel?: Channel
  frame?: number
  end?: number
  reason?: string
  file?: FileRef
  purpose?: string
}
export function* sources(e: Entry): Generator<SourceRow & { file?: Source }> {
  if (e.container) {
    yield { role: e.cut ? 'cut' : 'recording', file: e.container }
  } else {
    const used = channels.filter(c => e.slots.some(s => !!s[c]))
    let prev: number | undefined
    for (const s of e.slots) {
      if (prev !== undefined && s.number > prev + 1)
        yield { role: 'frame', frame: prev + 1, end: s.number - 1, reason: 'missing_frames' }
      prev = s.number
      for (const channel of used) {
        const file = s[channel],
          frame = s.number
        if (!file) {
          yield { role: channel, frame, reason: 'missing_channel' }
          continue
        }
        const g = e.info
        const role =
          file.mapRole ??
          (g.kind === 'points' || g.kind === 'table' ? g.kind : g.rawBytes ? 'raw' : channel)
        yield { role, channel, frame, file }
      }
    }
  }
  if (e.annotation) yield { role: 'mask', file: e.annotation }
  if (e.timing) yield { role: 'timing', file: e.timing }
}

type Reading = {
  format?: string
  columns?: number
  lines?: number
  points?: number
  reason?: string
  detail?: string
}
const raster = (r: Raster, lines = r.height): Reading => ({ format: r.format, columns: r.width, lines })

/** Check every payload used by the viewer, including pages hidden by the
 * initial preview. Never retain the individual buffers in the report. */
async function inspect(engine: Engine, s: SourceRow, tick: () => Promise<void>): Promise<Reading> {
  const ds = engine.active
  if (s.role === 'mask') return raster(await engine.referenceMask())
  if (s.role === 'timing') {
    const t = await readTimingFile(ds, engine.timing!)
    return {
      lines: t.length,
      ...(t.skipped ? { reason: 'outside_recording', detail: String(t.skipped) } : {}),
    }
  }
  const p = engine.points
  if (p)
    return {
      format: p.format,
      points: p.xyz.length / 3,
      ...(p.rejected ? { reason: 'rejected_points', detail: String(p.rejected) } : {}),
    }
  const expanded = ds.streamLines || ds.tiffPages
  if (s.channel && !expanded) {
    const frame = s.frame!
    const actual = engine.sourceChannel(frame, s.file as RecordFile)
    check(actual, '源文件未能解码或关联到对应帧')
    const r = await engine.layer(frame, actual)
    check(r, '未能读取对应通道')
    return raster(r)
  }
  // Page stacks keep a single catalog entry. Validate the entire physical file.
  const used = channels.filter(c => (c === 'x' ? ds.paired : !!ds.defaults[c]))
  const selected = s.channel ? [used.length === 1 ? used[0] : s.channel] : used
  const formats = new Set<string>()
  for (let i = ds.first; i <= ds.last; i++) {
    for (const ch of selected) {
      const r = await engine.layer(i, ch)
      check(r, '未能读取对应通道')
      formats.add(r.format)
    }
    await tick()
  }
  const missing = ds.recording?.missing
  return {
    columns: ds.cols,
    lines: lineCount(ds),
    format: [...formats].join('/'),
    ...(missing ? { reason: 'missing_lines', detail: String(missing) } : {}),
  }
}

type Status = 'indexed' | 'read' | 'check' | 'missing' | 'skipped' | 'failed'
type Item = SourceRow & Reading & { group?: Entry['info']; status: Status }
function record(s: Item) {
  const g = s.group,
    file = s.file,
    p = g?.pointPage
  return row([
    s.status,
    s.reason,
    s.detail,
    g ? g.id + 1 : '',
    g ? groupLabel(g) : '',
    s.role,
    s.frame,
    s.end ?? s.frame,
    file?.path,
    file?.archive,
    file?.size,
    p?.first,
    p?.count,
    s.format,
    s.columns,
    s.lines,
    s.points,
    s.purpose,
  ])
}

export async function inventory(engine: Engine, job: InventoryJob, progress?: Progress) {
  const { entries, omissions } = engine.directory
  const counts: Record<Status, number> = {
    indexed: 0,
    read: 0,
    check: 0,
    missing: 0,
    skipped: 0,
    failed: 0,
  }
  const lines = [
    row([
      'status',
      'reason',
      'detail',
      'group_index',
      'group',
      'role',
      'frame',
      'last_frame',
      'path',
      'archive',
      'bytes',
      'point_start',
      'point_count',
      'format',
      'columns',
      'lines',
      'valid_points',
      'purpose',
    ]),
  ]
  function put(item: Item) {
    counts[item.status]++
    lines.push(record(item))
  }
  const notify = pace(progress)
  const total = entries.reduce((n, e) => n + e.info.files, 0) + omissions.length
  let done = 0
  const tick = () => notify(done / Math.max(total, 1))
  await notify(0, true)
  for (const entry of entries) {
    const group = entry.info
    const option = job.current?.id === group.id ? job.current : undefined
    const needsLayout = group.rawBytes && !option?.raw
    let selected: Engine | undefined,
      error = ''
    if (job.verify && !needsLayout) {
      try {
        selected = await engine.select({ ...option, id: group.id, full: true })
      } catch (err) {
        error = message(err)
        if (group.files > 1)
          put({ group, status: 'failed', role: 'group', reason: 'open_group', detail: error })
      }
    }
    const tail = await engine.depthTail(entry)
    for (const s of sources(entry)) {
      if (tail !== undefined && s.frame === tail) {
        if (s.role === 'image' && !s.file) continue
        s.purpose = 'depth_tail'
      }
      if (!s.file) {
        put({ ...s, group, status: 'missing' })
        continue
      }
      const item: Item = { ...s, group, status: 'indexed' }
      if (group.issues.length) {
        item.status = 'check'
        item.reason = 'group_warning'
        item.detail = group.issues.join(' · ')
      }
      if (job.verify) {
        if (needsLayout) Object.assign(item, { status: 'check', reason: 'raw_layout_required' })
        else
          try {
            let read: Reading
            if (selected) read = await inspect(selected, s, tick)
            else {
              // When channels are incompatible a valid source is still readable
              // on its own. Keep the separate group error in the inventory.
              check(group.files > 1 && s.channel, error)
              const source = await readRecord(s.file as RecordFile, option?.mode, option?.raw)
              check(source.kind === 'raster', error)
              read = { ...raster(source), reason: 'read_separately' }
            }
            Object.assign(item, read)
            item.status = item.reason ? 'check' : 'read'
          } catch (err) {
            Object.assign(item, { status: 'failed', reason: 'read_error', detail: message(err) })
          }
      }
      put(item)
      done++
      await tick()
    }
  }
  for (const o of omissions) {
    put({
      role: 'file',
      status: o.reason === 'index_error' ? 'failed' : 'skipped',
      reason: o.reason,
      detail: o.detail,
      file: o,
    })
    done++
    await tick()
  }
  await notify(1, true)
  return { csv: csvBlob(lines), counts }
}

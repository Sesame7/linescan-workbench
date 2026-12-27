import { recordAt, version, type Dataset } from './model.ts'
import { peerPosition } from './compare.ts'
import { blockAt, blockCenter } from './blocks.ts'
import { surfaceStatus, type Surface, type SurfaceJob } from './surface.ts'
import { csvBlob, row } from './csv.ts'
import { scoreColumns, scoreCells } from './scores.ts'

export function surfaceCSV(ds: Dataset, job: SurfaceJob, s: Surface) {
  const { spec: q, match: m } = s,
    { scale, settings: t } = job
  const lag = q.channel === 'height' ? t.offset : 0
  const { title, incomplete } = surfaceStatus(s)
  const o = s.overlap
  const blocks = s.blocks,
    unit = blocks ? 'blocks' : 'pixels'
  const out = [
    row([
      'rank',
      'peak',
      'mean',
      unit,
      'area_mm2',
      'peak_col',
      'scan_line',
      'frame',
      'row',
      'min_col',
      'max_col',
      'first_line',
      'last_line',
      'ref_col',
      'ref_line',
      'ref_frame',
      'ref_row',
      'status',
      'incomplete',
      'regions',
      'listed',
      'flagged_' + unit,
      'ignored_' + unit,
      'compared',
      'total',
      'min',
      'max',
      'mean_all',
      'rms',
      'channel',
      'reference',
      'level',
      'unit',
      'direction',
      'limit',
      'threshold_used',
      'min_' + unit,
      'min_valid_percent',
      'roi_left',
      'roi_right_inclusive',
      'roi_first_line',
      'roi_last_line',
      'offset_lines',
      'missing_value',
      'minimum',
      'maximum',
      'column_mm',
      'line_mm',
      'z_mm',
      'reference_group',
      'reverse_reference',
      'search_radius',
      'dx',
      'dy',
      'correlation',
      'overlap_samples',
      'total_samples',
      'workbench_version',
      ...(m?.pass ? ['registration', 'reference_lag', 'correlation_channel'] : []),
      ...(blocks
        ? [
            'square_px',
            'partial_blocks',
            'interleaved',
            'median_difference',
            'offset_removed',
            'centered',
            'current_median',
            'reference_median',
            'current_points',
            'reference_points',
            'raw_difference',
          ]
        : []),
      ...(q.model ? ['training_image', 'training_sources', 'trees'] : []),
      ...(q.ridge ? ['background_distance_px', 'min_span_px'] : []),
      ...(o || s.maskIssue ? ['reference_mask', ...scoreColumns, 'mask_error'] : []),
    ]),
  ]
  const shared = [
    title,
    incomplete,
    s.count,
    s.spots.length,
    s.flagged,
    s.small,
    s.valid,
    s.total,
    s.min,
    s.max,
    s.mean,
    s.rms,
    q.channel,
    q.baseline,
    q.level,
    s.unit,
    q.sign,
    q.tolerance,
    s.threshold,
    q.minimum,
    q.minValid,
    q.box.left,
    q.box.right - 1,
    q.box.top,
    q.box.bottom - 1,
    lag,
    t.missing,
    t.floor,
    t.ceiling,
    scale.column,
    scale.pitch,
    scale.z,
    m?.name,
    m?.reverse,
    m?.radius,
    m?.pass ? null : m?.dx,
    m?.pass ? null : m?.dy,
    m?.score,
    m?.pairs,
    m?.total,
    version,
    ...(m?.pass ? ['pass', m.refLag, 'image'] : []),
    ...(blocks
      ? [blocks.step, blocks.partial, blocks.interleaved, blocks.median, blocks.offset, !!m?.center]
      : []),
  ]
  const rest = [
    ...(q.model ? [s.seenTraining, q.model.sources.length, q.model.trees.length] : []),
    ...(q.ridge ? [q.ridge.radius, q.ridge.span] : []),
    ...(o || s.maskIssue ? [ds.annotation, ...scoreCells(o), s.maskIssue] : []),
  ]
  for (const [i, p] of s.spots.entries()) {
    const { col, line, box: b } = p
    const coord = recordAt(ds, line, lag)
    const ref = m ? peerPosition(m, col, line) : undefined
    const k = blocks ? blockAt(blocks, p) : 0
    out.push(
      row([
        i + 1,
        p.peak,
        p.mean,
        p.count,
        s.pixelArea ? p.count * s.pixelArea : null,
        col,
        line,
        coord.frame,
        coord.row,
        b.left,
        b.right - 1,
        b.top,
        b.bottom - 1,
        ref?.col,
        ref?.line,
        ref?.frame,
        ref?.row,
        ...shared,
        ...(blocks
          ? [
              blocks.current[k],
              blocks.reference[k],
              blocks.count[k],
              blocks.refCount[k],
              blocks.current[k] - blocks.reference[k],
            ]
          : []),
        ...rest,
      ]),
    )
  }
  if (!s.spots.length) out.push(row([...Array(17), ...shared, ...Array(blocks ? 5 : 0), ...rest]))
  return csvBlob(out)
}

export async function blocksCSV(ds: Dataset, job: SurfaceJob, s: Surface, signal?: AbortSignal) {
  const b = s.blocks!,
    m = s.match!
  const lag = s.spec.channel === 'height' ? job.settings.offset : 0
  const out: BlobPart[] = [
    row([
      'block_col',
      'block_row',
      'size_px',
      'full',
      'col',
      'scan_line',
      'frame',
      'row',
      'ref_col',
      'ref_line',
      'ref_frame',
      'ref_row',
      'current_points',
      'reference_points',
      'current_median',
      'reference_median',
      'raw_difference',
      'offset_removed',
      'difference',
      'flagged',
      'unit',
      'channel',
      'reference_group',
      'version',
    ]),
  ]
  let chunk = ''
  for (let k = 0; k < s.total; k++) {
    const i = k % b.width,
      j = Math.floor(k / b.width)
    const full =
      (i + 1) * b.step <= b.box.right - b.box.left && (j + 1) * b.step <= b.box.bottom - b.box.top
    const p = full ? blockCenter(b, k) : null
    const r = p ? recordAt(ds, p.line, lag) : null
    const t = p ? peerPosition(m, p.col, p.line) : null
    chunk += row([
      i,
      j,
      b.step,
      full,
      p?.col,
      p?.line,
      r?.frame,
      r?.row,
      t?.col,
      t?.line,
      t?.frame,
      t?.row,
      b.count[k],
      b.refCount[k],
      b.current[k],
      b.reference[k],
      b.current[k] - b.reference[k],
      b.offset,
      s.delta[k],
      Number.isFinite(s.delta[k]) ? !!s.mask[k] : null,
      s.unit,
      s.spec.channel,
      m.name,
      version,
    ])
    if ((k & 8191) === 8191) {
      out.push(new Blob([chunk]))
      chunk = ''
      await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
    }
  }
  out.push(chunk)
  return csvBlob(out)
}

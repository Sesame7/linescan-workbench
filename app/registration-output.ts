import { check, inputPoint, version } from './model.ts'
import type { Engine } from './data.ts'
import { csvBlob, row } from './csv.ts'
import { inverse, mapped, matrix, type Vec, type Rigid } from './rigid.ts'
import {
  type PointLink,
  type Registration,
  type RegisterJob,
  registrationStatus,
  pairFor,
  visitDistances,
} from './registration.ts'
import { type Side } from './point-pair.ts'
import { Neighborhood } from './neighbors.ts'
import { pace, type Progress } from './window.ts'

export function registrationCSV(r: Registration) {
  const { spec, solution: s } = r
  const { transform: t } = s
  const { status, error } = registrationStatus(r)
  const lines = [
    row([
      'record',
      'input_index',
      'nearest_or_pair_index',
      'original_x',
      'original_y',
      'original_z',
      'reference_frame_x',
      'reference_frame_y',
      'reference_frame_z',
      'opposite_x',
      'opposite_y',
      'opposite_z',
      'distance',
      'distance_unit',
      'xyz_to_distance_factor',
      'measured',
      'omitted',
      'mean',
      'rms',
      'median',
      'p95',
      'maximum',
      'within',
      'coverage_pct',
      'limit',
      'min_coverage_pct',
      'status',
      'warning',
      'method',
      'used',
      'fit_sample',
      'iterations',
      'initial_fit_rms',
      'final_fit_rms',
      'ambiguous',
      'stalled',
      'current',
      'reference',
      'source_digest',
      'reference_digest',
      'source_origin_x',
      'source_origin_y',
      'source_origin_z',
      'target_origin_x',
      'target_origin_y',
      'target_origin_z',
      ...Array.from({ length: 16 }, (_, k) => 'm' + Math.floor(k / 4) + (k % 4)),
      'workbench_version',
    ]),
  ]
  function add(kind: string, p: PointLink, side?: Side) {
    const d = side ? r[side] : undefined
    lines.push(
      row([
        kind,
        p.id,
        p.match,
        ...p.original,
        ...p.aligned,
        ...p.neighbor,
        p.distance,
        r.unit,
        r.scale,
        d?.count,
        d?.omitted,
        d?.mean,
        d?.rms,
        d?.median,
        d?.p95,
        d?.max,
        d?.within,
        d?.within !== undefined ? (100 * d.within) / d.count : undefined,
        spec.tolerance,
        spec.tolerance === null ? undefined : spec.minCoverage,
        status,
        error,
        spec.method,
        s.used,
        s.total,
        s.iterations,
        s.before === undefined ? undefined : s.before * r.scale,
        s.after === undefined ? undefined : s.after * r.scale,
        s.ambiguous,
        s.stalled,
        r.source,
        spec.reference,
        r.sourceDigest,
        spec.digest,
        ...t.from,
        ...t.to,
        ...matrix(t),
        version,
      ]),
    )
  }
  add('current_to_reference', r.current.worst, 'current')
  add('reference_to_current', r.reference.worst, 'reference')
  for (const p of r.controls) add('control', p)
  return csvBlob(lines)
}
export function colorLimit(r: Registration) {
  const max = Math.max(r.current.max, r.reference.max)
  const magnitude = Math.max(
    ...r.solution.transform.from.map(Math.abs),
    ...r.solution.transform.to.map(Math.abs),
    1,
  )
  return r.spec.tolerance ?? Math.max(max, Number.EPSILON * magnitude * r.scale * 512)
}
export function tintGap(d: number, limit: number, out: Uint8Array, k: number) {
  const v = Math.min(1, d / limit)
  out[k] = d > limit ? 253 : Math.round(42 + 205 * v)
  out[k + 1] = d > limit ? 79 : Math.round(170 + 23 * v)
  out[k + 2] = d > limit ? 54 : Math.round(191 - 111 * v)
}
export interface DifferenceFile extends RegisterJob {
  side: Side
  transform: Rigid
  sourceDigest: string
  limit: number
}
/** Stream matches into a fixed-stride binary vertex buffer, preserving double
 * precision at large map origins. Both files use the reference coordinate frame. */
export async function differenceFile(e: Engine, job: DifferenceFile, progress?: Progress) {
  const { a, b, scale } = await pairFor(e, job)
  check(a.digest === job.sourceDigest, '当前点云已变化，请重新对照')
  const tick = pace(progress)
  const { side, transform: t, limit } = job
  const reverse = side === 'reference'
  const p = reverse ? b : a,
    q = reverse ? a : b
  const tree = await Neighborhood.build(q.xyz, 3, n => tick(0.3 * n), undefined, true)
  const count = p.xyz.length / 3
  const head = [
    'ply',
    'format binary_little_endian 1.0',
    'comment LineScan Workbench ' + version,
    'comment reference XYZ in input units, measured points only',
    'comment direction ' + side,
    'comment distance_unit ' + (scale.xyz ? 'mm' : 'source') + ' factor ' + (scale.xyz ?? 1),
    'comment matrix_current_to_reference ' + matrix(t).join(' '),
    'comment source_digest ' + a.digest,
    'comment reference_digest ' + b.digest,
    'element vertex ' + count,
    'property double x',
    'property double y',
    'property double z',
    'property double input_index',
    'property double nearest_index',
    'property double distance',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header',
    '',
  ].join('\n')
  const bytes = new Uint8Array(51 * count)
  const data = new DataView(bytes.buffer)
  const tmp: Vec = [0, 0, 0]
  await visitDistances(
    p,
    reverse ? inverse(t) : t,
    tree,
    scale.xyz ?? 1,
    n => tick(0.3 + 0.69 * n),
    (i, j, d) => {
      const k = 51 * i
      if (!reverse) mapped(t, p.xyz, 3 * i, tmp)
      for (let c = 0; c < 3; c++) data.setFloat64(k + 8 * c, reverse ? p.xyz[3 * i + c] : tmp[c], true)
      data.setFloat64(k + 24, inputPoint(p, i), true)
      data.setFloat64(k + 32, inputPoint(q, j), true)
      data.setFloat64(k + 40, d, true)
      tintGap(d, limit, bytes, k + 48)
    },
  )
  await tick(1, true)
  return new Blob([head, bytes], { type: 'application/octet-stream' })
}

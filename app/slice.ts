import { check, measuredZ, inputPoint, rangeOK, version, type Limits, type Points } from './model.ts'
import { pace, type Progress } from './window.ts'
export type Axis = 0 | 1 | 2
export interface SliceJob {
  normal: Axis
  mesh: boolean
  center?: number
  thickness?: number
  settings: Limits
  exportCSV?: boolean
}
export interface Slice {
  normal: Axis
  mesh: boolean
  min: number
  max: number
  center: number
  thickness: number
  total: number
  xyz: Float64Array
  ids: Float64Array
  csv?: Blob
}
export const axisNames = ['X', 'Y', 'Z']
export const plotAxes = (normal: Axis) => (normal === 0 ? [1, 2] : normal === 1 ? [0, 2] : [0, 1])
const displayBudget = 60000
const byteLimit = 128 * 1024 * 1024
/** Point slices always use finite measured returns. Facet slices are explicitly
 * geometric intersections of the displayed mesh. No implicit surface fit. */
export async function slice(points: Points, job: SliceJob, progress?: Progress): Promise<Slice> {
  const { normal, mesh, settings } = job
  const faces = mesh ? points.mesh?.faces : undefined
  check([0, 1, 2].includes(normal) && (!mesh || faces), '剖切轴或面索引无效')
  const xyz = points.xyz,
    n = xyz.length / 3
  const tick = pace(progress)
  const z = (i: number) => (mesh ? xyz[3 * i + 2] : measuredZ(points, i))
  const coord = (i: number) => (normal === 2 ? z(i) : xyz[i * 3 + normal])
  let min = Infinity,
    max = -Infinity
  for (let i = 0; i < n; i++) {
    if ((i & 65535) === 0) await tick((0.2 * i) / n)
    if (!rangeOK(z(i), settings)) continue
    min = Math.min(min, coord(i))
    max = Math.max(max, coord(i))
  }
  check(Number.isFinite(max - min), '筛选后没有可用点')
  const center = job.center ?? min + (max - min) / 2
  const thickness = mesh ? 0 : (job.thickness ?? ((max - min) / 100 || 1))
  check(
    Number.isFinite(center) && Number.isFinite(thickness) && (mesh || thickness > 0),
    '剖切位置或厚度无效',
  )
  const width = mesh ? 6 : 3
  const capacity = Math.min(displayBudget, faces ? faces.length / 3 : n)
  const data = new Float64Array(capacity * width),
    ids = new Float64Array(capacity)
  let step = 1,
    total = 0,
    kept = 0
  const parts: Blob[] = []
  let bytes = 0
  const rows: string[] = []
  const detail = job.exportCSV
  const intensity = mesh ? undefined : points.intensity
  const common = [
    mesh ? 'mesh_intersection' : 'measured_point',
    axisNames[normal],
    center,
    thickness,
    settings.missing,
    settings.floor,
    settings.ceiling,
    version,
  ].join(',')
  if (detail)
    rows.push(
      'source_index,endpoint,x,y,z,method,normal_axis,center,thickness,missing_value,minimum,maximum,version' +
        (intensity ? ',intensity' : ''),
    )
  function flush() {
    if (!rows.length) return
    const b = new Blob([rows.join('\r\n') + '\r\n'])
    bytes += b.size
    check(bytes <= byteLimit, '剖切 CSV 超过 128 MiB，请缩小范围')
    parts.push(b)
    rows.length = 0
  }
  const buf = new Float64Array(6)
  function emit(id: number, value?: number) {
    if (detail) {
      rows.push(
        [
          id,
          0,
          buf[0],
          buf[1],
          buf[2],
          common,
          ...(intensity ? [Number.isFinite(value) ? value : null] : []),
        ].join(','),
      )
      if (mesh) rows.push([id, 1, buf[3], buf[4], buf[5], common].join(','))
      if (rows.length >= 4096) flush()
    }
    if (total++ % step) return
    // Deterministic bounded display sample, independent of the full CSV.
    if (kept >= capacity) {
      for (let i = 0; i < kept; i += 2) {
        ids[i / 2] = ids[i]
        data.copyWithin((i * width) / 2, i * width, i * width + width)
      }
      kept = Math.ceil(kept / 2)
      step *= 2
    }
    ids[kept] = id
    for (let j = 0; j < width; j++) data[kept * width + j] = buf[j]
    kept++
  }
  if (!faces) {
    for (let i = 0; i < n; i++) {
      if ((i & 32767) === 0) await tick(0.2 + (0.79 * i) / n)
      if (!rangeOK(z(i), settings) || Math.abs(coord(i) - center) > thickness / 2) continue
      buf[0] = xyz[i * 3]
      buf[1] = xyz[i * 3 + 1]
      buf[2] = z(i)
      emit(inputPoint(points, i), intensity?.[i])
    }
  } else {
    let count = 0
    function edge(a: number, b: number, da: number, db: number) {
      if (da < 0 === db < 0) return
      const t = da / (da - db)
      for (let j = 0; j < 3; j++) {
        const u = xyz[a * 3 + j],
          v = xyz[b * 3 + j]
        buf[3 * count + j] = j === normal ? center : u + t * (v - u)
      }
      count++
    }
    for (let k = 0; k < faces.length; k += 3) {
      if ((k & 32767) === 0) await tick(0.2 + (0.79 * k) / faces.length)
      const a = faces[k],
        b = faces[k + 1],
        c = faces[k + 2]
      if (!rangeOK(z(a), settings) || !rangeOK(z(b), settings) || !rangeOK(z(c), settings)) continue
      const da = coord(a) - center,
        db = coord(b) - center,
        dc = coord(c) - center
      // Half-open crossing convention avoids duplicating shared vertices.
      // Fully coplanar triangles and point contacts have no unique segment.
      count = 0
      edge(a, b, da, db)
      edge(b, c, db, dc)
      edge(c, a, dc, da)
      if (count === 2 && (buf[0] !== buf[3] || buf[1] !== buf[4] || buf[2] !== buf[5])) emit(k / 3)
    }
  }
  await tick(1, true)
  flush()
  return {
    normal,
    mesh,
    min,
    max,
    center,
    thickness,
    total,
    xyz: data.subarray(0, kept * width),
    ids: ids.subarray(0, kept),
    csv: detail ? new Blob(parts, { type: 'text/csv;charset=utf-8' }) : undefined,
  }
}

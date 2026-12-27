import { makeCloud, meshCapacity } from './cloud.ts'
import { axisX } from './raster.ts'
import type { Engine } from './data.ts'
import { meshLight } from './faces.ts'
import { check, sourceAt, type Bounds, type Cloud, type Options, type Triangles } from './model.ts'
import { areaSize, checkedBox, median, pace, type Progress, type Pace } from './window.ts'

export interface MeshOptions {
  smooth: 'off' | 'median' | 'bilateral'
  fill: boolean
  /** Maximum permitted height change for a mesh edge, in source Z increments. */
  jump: number | null
}
export const defaultMesh = (): MeshOptions => ({ smooth: 'off', fill: false, jump: null })
export const gridLimit = 4_200_000
export function checkedMesh(recipe: MeshOptions) {
  check(recipe && typeof recipe === 'object', '网格参数无效')
  const { smooth, jump, fill } = recipe
  check(
    ['off', 'median', 'bilateral'].includes(smooth) &&
      typeof fill === 'boolean' &&
      (jump === null || (Number.isFinite(jump) && jump > 0)),
    '网格参数无效',
  )
  return { smooth, jump, fill }
}

type Grid = {
  points: Cloud
  grid: Int32Array
  w: number
  h: number
  gap: number
  tick: Pace
  xy: boolean
  maxY?: number
}
/** The only skipped columns are a verified LR head's interleaved no-returns.
 * A rejected height inside the user's range mask is a hard boundary. */
function thresholds(
  { points: { xyz, origin, sampled }, grid, w, gap, xy }: Grid,
  box: Bounds,
  manual: number | null,
) {
  const stride = Math.max(1, Math.floor(sampled / 40000))
  const dx: number[] = [],
    dy: number[] = [],
    dz: number[] = []
  let peak = 0
  // Include the first contiguous block to avoid aliasing very narrow scans.
  for (let i = 0; i < sampled; i += i < 1024 ? 1 : stride) {
    const x = origin![i * 2] - box.left,
      y = origin![i * 2 + 1] - box.top
    const k = y * w + x
    const z = xyz[i * 3 + 2]
    peak = Math.max(peak, Math.abs(z))
    if (y && grid[k - w] > 0) {
      const above = (grid[k - w] - 1) * 3
      dz.push(Math.abs(z - xyz[above + 2]))
      if (xy) dy.push(Math.hypot(xyz[3 * i] - xyz[above], xyz[3 * i + 1] - xyz[above + 1]))
    }
    for (let d = 1; d <= gap && d <= x; d++) {
      const left = grid[k - d]
      if (left < 0) break
      if (!left) continue
      const delta = xyz[i * 3] - xyz[(left - 1) * 3]
      const span = xy ? Math.hypot(delta, xyz[i * 3 + 1] - xyz[(left - 1) * 3 + 1]) : Math.abs(delta)
      if (span > 0) dx.push(span)
      dz.push(Math.abs(z - xyz[(left - 1) * 3 + 2]))
      break
    }
  }
  dx.sort((a, b) => a - b)
  dz.sort((a, b) => a - b)
  const maxX = (dx[Math.floor(dx.length / 2)] ?? 0) * 3
  const mid = dz[dz.length >> 1] ?? 0
  const usedJump =
    manual ??
    Math.max(
      mid * 6,
      (dz[Math.floor(dz.length * 0.75)] ?? 0) * 3,
      Number.EPSILON * Math.max(1, peak) * 128,
    )
  check(Number.isFinite(maxX) && Number.isFinite(usedJump), '坐标跨度过大，无法建立网格')
  const maxY = xy ? 3 * (dy.sort((a, b) => a - b)[dy.length >> 1] ?? 0) : undefined
  check(maxY === undefined || Number.isFinite(maxY), '坐标跨度过大，无法建立网格')
  return { maxX, usedJump, maxY }
}

/** Hole filling uses only eight measured neighbours and a known X. Never
 * extrapolate a boundary, fill a filtered point, or use a previous fill. */
async function fillHoles(
  engine: Engine,
  box: Bounds,
  settings: Options,
  s: Grid,
  changes: NonNullable<Triangles['edits']>,
  jump: number,
  maxX: number,
) {
  const ds = engine.active
  check(!ds.paired && !ds.coordinates, '逐点 X 数据不插补缺失坐标')
  const { w, h, grid, points: p, tick } = s
  // makeCloud reserved exactly the native cell budget, including invalid cells.
  const xyz = new Float64Array(p.xyz.buffer),
    origin = new Uint32Array(p.origin!.buffer)
  const light = new Uint8Array(p.light!.buffer)
  const texture = p.texture && new Float64Array(p.texture.samples.buffer)
  const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]
  const measured = p.sampled
  let n = measured
  for (let y = 1; y < h - 1; y++) {
    const line = box.top + y
    const loc = sourceAt(ds, line, settings.offset)
    let layer
    for (let j = 1; j < w - 1; j++) {
      const k = y * w + j
      if (grid[k] !== 0) continue
      let lo = Infinity,
        hi = -Infinity,
        sum = 0
      for (const d of offsets) {
        const id = grid[k + d] - 1
        if (id < 0 || id >= measured) {
          sum = NaN
          break
        }
        const z = xyz[id * 3 + 2]
        lo = Math.min(z, lo)
        hi = Math.max(z, hi)
        sum += z / 8
      }
      if (!Number.isFinite(sum) || hi - lo > jump) continue
      layer ??= await engine.layer(loc.frame, 'height')
      if (!layer) continue
      const col = box.left + j,
        at = loc.row * ds.cols + col
      const z = layer.data[at]
      if (
        layer.absent?.[at] ||
        (layer.mask && !layer.mask[at] && Number.isFinite(z) && z !== layer.invalid)
      )
        continue
      if (Number.isFinite(z) && z !== settings.missing && z !== layer.invalid) continue
      const x = axisX(layer, at, col) ?? (ds.axis ? NaN : col * settings.step)
      const u = xyz[(grid[k - 1] - 1) * 3],
        v = xyz[(grid[k + 1] - 1) * 3]
      if (
        !Number.isFinite(x) ||
        !((u < x && x < v) || (v < x && x < u)) ||
        Math.max(Math.abs(u - x), Math.abs(v - x)) > maxX
      )
        continue
      check(n < changes.codes.length, '插补后超过 200 万顶点，请缩小选区')
      xyz[n * 3] = x
      xyz[n * 3 + 1] = line * settings.pitch
      xyz[n * 3 + 2] = sum
      origin[2 * n] = col
      origin[2 * n + 1] = line
      light[n] = 160
      if (texture && p.texture) texture[n * p.texture.channels] = NaN
      changes.raw[n] = z
      changes.codes[n] = 2
      changes.filled++
      grid[k] = ++n
    }
    if ((y & 15) === 15) await tick(0.42 + (0.12 * y) / h)
  }
  p.sampled = n
  p.xyz = xyz.subarray(0, 3 * n)
  p.origin = origin.subarray(0, 2 * n)
  p.light = light.subarray(0, n)
  if (texture && p.texture) p.texture.samples = texture.subarray(0, n * p.texture.channels)
}

/** One pass with immutable input. Do not smear across a step even when a
 * median kernel contains more pixels on the opposite side than on this one. */
async function smooth(
  s: Grid,
  changes: NonNullable<Triangles['edits']>,
  method: MeshOptions['smooth'],
  jump: number,
  maxX: number,
) {
  const {
    w,
    h,
    grid,
    points: { xyz },
    gap,
    tick,
  } = s
  const { raw, codes } = changes
  const buf = new Float64Array(9)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = y * w + x,
        id = grid[k] - 1
      if (id < 0 || codes[id] === 2) continue
      const z = raw[id],
        u = xyz[id * 3]
      let count = 0,
        weight = 0,
        delta = 0
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
        const off = v * w + x
        for (let sign = -1; sign <= 1; sign++) {
          let q = grid[off]
          if (sign) {
            for (let d = 1; d <= gap; d++) {
              const c = x + sign * d
              q = c < 0 || c >= w ? -1 : grid[off + sign * d]
              if (q) break
            }
          }
          if (q <= 0 || codes[q - 1] === 2) continue
          const value = raw[q - 1],
            dz = value - z
          const dx = xyz[3 * (q - 1)] - u
          if (Math.abs(dz) > jump) continue
          if (s.maxY === undefined) {
            if (Math.abs(dx) > maxX) continue
          } else {
            const limit = v === y ? maxX : sign ? Math.hypot(maxX, s.maxY) : s.maxY
            if (Math.hypot(dx, xyz[3 * (q - 1) + 1] - xyz[3 * id + 1]) > limit) continue
          }
          buf[count++] = value
          if (method === 'bilateral') {
            const factor = (sign ? 1 : 2) * (y === v ? 2 : 1) * Math.exp(-4.5 * (dz / jump) ** 2)
            weight += factor
            delta += factor * dz
          }
        }
      }
      if (count < 4) continue
      const value = method === 'median' ? median(buf, count) : z + delta / weight
      if (
        Number.isFinite(value) &&
        Math.abs(value - z) > Number.EPSILON * Math.max(1, Math.abs(z)) * 8
      ) {
        xyz[id * 3 + 2] = value
        codes[id] = 1
        changes.smoothed++
      }
    }
    if ((y & 15) === 15) await tick(0.54 + (0.18 * y) / h)
  }
}

// Join only intact four-corner cells in adjacent acquisition rows. Bound both
// axes, reject foldovers, and split along the smaller height discontinuity.
async function triangulate(
  s: Grid,
  jump: number,
  maxX: number,
  changes?: NonNullable<Triangles['edits']>,
) {
  const { points: p, grid, w, h, gap, tick } = s
  const xyz = p.xyz
  const out = new Uint32Array(Math.min((w - 1) * (h - 1), p.sampled) * 6)
  let n = 0
  const raw = (i: number) => (changes && changes.codes[i] !== 2 ? changes.raw[i] : xyz[3 * i + 2])
  const ok = (a: number, b: number, limit = maxX) =>
    Math.abs(raw(a) - raw(b)) <= jump &&
    Math.abs(xyz[a * 3 + 2] - xyz[b * 3 + 2]) <= jump &&
    (s.xy
      ? Math.hypot(xyz[3 * a] - xyz[3 * b], xyz[3 * a + 1] - xyz[3 * b + 1]) <= limit
      : Math.abs(xyz[a * 3] - xyz[b * 3]) <= maxX)
  const turn = (a: number, b: number, c: number) =>
    (xyz[b * 3] - xyz[a * 3]) * (xyz[c * 3 + 1] - xyz[a * 3 + 1]) -
    (xyz[b * 3 + 1] - xyz[a * 3 + 1]) * (xyz[c * 3] - xyz[a * 3])
  function triangle(a: number, b: number, c: number, flip: boolean) {
    out[n++] = a
    out[n++] = flip ? c : b
    out[n++] = flip ? b : c
  }
  for (let y = 1; y < h; y++) {
    let prev = -1
    for (let x = 0; x < w; x++) {
      const k = y * w + x,
        top = grid[k - w],
        bottom = grid[k]
      if (!top && !bottom) continue
      if (top <= 0 || bottom <= 0) {
        prev = -1
        continue
      }
      const start = prev
      prev = x
      if (start < 0 || x - start > gap) continue
      const a = grid[y * w + start - w] - 1,
        b = top - 1,
        c = grid[y * w + start] - 1,
        d = bottom - 1
      if (!ok(a, b) || !ok(c, d) || !ok(a, c, s.maxY) || !ok(b, d, s.maxY)) continue
      // A rotated grid need not have increasing X. Require a consistent
      // projected winding at all corners before joining an XYZ quad.
      const u = s.xy ? turn(a, b, c) : xyz[3 * b] - xyz[3 * a]
      if (s.xy) {
        if (!(u * turn(a, b, d) > 0 && u * turn(a, d, c) > 0 && u * turn(b, d, c) > 0)) continue
      } else if (u * (xyz[3 * d] - xyz[3 * c]) <= 0) continue
      const ad = Math.abs(raw(a) - raw(d)),
        bc = Math.abs(raw(b) - raw(c))
      if (Math.min(ad, bc) > jump * Math.SQRT2) continue
      if (ad <= bc) {
        triangle(a, b, d, u < 0)
        triangle(a, d, c, u < 0)
      } else {
        triangle(a, b, c, u < 0)
        triangle(b, d, c, u < 0)
      }
    }
    if ((y & 15) === 15) await tick(0.72 + (0.27 * y) / h)
  }
  check(n, '没有可连接的相邻扫描点，请检查选区和高度变化上限')
  return out.subarray(0, n)
}

export async function makeMesh(
  engine: Engine,
  box: Bounds,
  settings: Options,
  recipe: MeshOptions,
  progress?: Progress,
) {
  if (engine.points) {
    const p = await makeCloud(engine, box, settings, progress, new Int32Array())
    p.light = meshLight(p.xyz, p.mesh!.faces)
    return p
  }
  const { smooth: method, jump, fill } = checkedMesh(recipe)
  const ds = engine.active
  checkedBox(ds, box, gridLimit)
  const w = box.right - box.left,
    h = box.bottom - box.top
  check(w > 1 && h > 1, '三角网需要至少两行两列')
  const tick = pace(progress)
  await tick(0, true)
  const grid = new Int32Array(areaSize(box))
  const p = await makeCloud(
    engine,
    box,
    settings,
    (i, n) => progress?.(Math.round((40 * i) / n), 100),
    grid,
  )
  await tick(0.4, true)
  const gap = ds.paired && (ds.presets || ds.cut?.flippedX) ? 3 : 1
  const s: Grid = { grid, points: p, w, h, tick, gap, xy: !!ds.coordinates }
  const { usedJump, maxX, maxY } = thresholds(s, box, jump)
  s.maxY = maxY
  let edits: Triangles['edits']
  if (fill || method !== 'off') {
    const limit = fill ? Math.min(grid.length, meshCapacity) : p.sampled
    edits = { raw: new Float64Array(limit), codes: new Uint8Array(limit), filled: 0, smoothed: 0 }
    for (let i = 0; i < p.sampled; i++) edits.raw[i] = p.xyz[i * 3 + 2]
    if (fill) await fillHoles(engine, box, settings, s, edits, usedJump, maxX)
    if (method !== 'off') await smooth(s, edits, method, usedJump, maxX)
    edits.raw = edits.raw.subarray(0, p.sampled)
    edits.codes = edits.codes.subarray(0, p.sampled)
    if (!edits.filled && !edits.smoothed) edits = undefined
  }
  const faces = await triangulate(s, usedJump, maxX, edits)
  p.mesh = {
    faces,
    edits,
    recipe: { ...recipe, usedJump, maxX, gap, ...(maxY !== undefined && { maxY }) },
  }
  p.light = meshLight(p.xyz, faces)
  await tick(1, true)
  return p
}

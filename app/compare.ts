import type { Engine } from './data.ts'
import {
  check,
  clamp,
  groupLabel,
  lineCount,
  type Dataset,
  type Bounds,
  type Scalar,
  type Options,
} from './model.ts'
import { readWindow, type Pace, type WindowData } from './window.ts'

export interface Peer {
  name: string
  reverse: boolean
  dx: number
  dy: number
  radius: number
}
export interface Match extends Peer {
  score: number | null
  pairs: number
  total: number
  refFirst: number
  refRows: number
  refLines: number
  refLag: number
  stream: boolean
}
export function checkedPeer(q: Peer): Peer {
  check(
    q &&
      typeof q.name === 'string' &&
      q.name.trim() &&
      q.name.length <= 384 &&
      !/[\0-\x1f/\\]/.test(q.name),
    '请选择唯一的基准组',
  )
  check(
    typeof q.reverse === 'boolean' &&
      [q.dx, q.dy, q.radius].every(Number.isSafeInteger) &&
      Math.abs(q.dx) <= 1e6 &&
      Math.abs(q.dy) <= 2147483647,
    '基准位置无效',
  )
  check(q.radius >= 0 && q.radius <= 64, '搜索半径应为 0 到 64 像素')
  const { name, reverse, dx, dy, radius } = q
  return { name, reverse, dx, dy, radius }
}
const otherLine = (line: number, q: Peer, lines: number) =>
  q.reverse ? lines - 1 - (line + q.dy) : line + q.dy
export function peerPosition(m: Match, col: number, line: number) {
  const ref = otherLine(line, m, m.refLines),
    n = ref + m.refLag
  return {
    col: col + m.dx,
    line: ref,
    frame: m.stream ? 1 : m.refFirst + Math.floor(n / m.refRows),
    row: m.stream ? n : n - Math.floor(n / m.refRows) * m.refRows,
  }
}
function bounds(ds: Dataset, b: Bounds, q: Peer) {
  const n = lineCount(ds)
  const a = otherLine(b.top, q, n),
    z = otherLine(b.bottom - 1, q, n)
  const box = {
    left: Math.max(0, b.left + q.dx - q.radius),
    right: Math.min(ds.cols, b.right + q.dx + q.radius),
    top: Math.max(0, Math.min(a, z) - q.radius),
    bottom: Math.min(n, Math.max(a, z) + 1 + q.radius),
  }
  check(box.right > box.left && box.bottom > box.top, '基准与选区没有重叠')
  return box
}
function pixelAt(ref: WindowData, col: number, line: number) {
  const b = ref.box
  if (col < b.left || col >= b.right || line < b.top || line >= b.bottom) return NaN
  return ref.data[(line - b.top) * ref.width + col - b.left]
}
/** Match with a deterministic, spatially stratified sample. The full-resolution
 * difference uses all valid positions, not just this subset. No interpolation. */
async function align(a: WindowData, b: WindowData, q: Peer, lines: number, tick: Pace) {
  const r = q.radius
  const step = Math.max(1, Math.sqrt(a.data.length / 3200))
  const stepX = Math.ceil(Math.max(step, a.width / 3200))
  const stepY = Math.ceil(Math.max(step, a.height / 3200))
  const xs: number[] = [],
    ys: number[] = [],
    zs: number[] = []
  let seed = 817
  const jitter = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return Math.floor((n * seed) / 4294967296)
  }
  for (let j = 0; j < a.height; j += stepY)
    for (let i = 0; i < a.width; i += stepX) {
      const x = i + jitter(Math.min(stepX, a.width - i)),
        y = j + jitter(Math.min(stepY, a.height - j))
      const v = a.data[y * a.width + x]
      if (!Number.isFinite(v)) continue
      xs.push(a.box.left + x + q.dx)
      ys.push(otherLine(a.box.top + y, q, lines))
      zs.push(v)
    }
  check(zs.length >= 24, '有效位置过少，无法自动对齐')
  const count = zs.length,
    side = 2 * r + 1
  const scores = new Float64Array(side * side).fill(-Infinity)
  let top = -Infinity,
    di = 0,
    dj = 0,
    pairs = 0
  const dir = q.reverse ? -1 : 1
  for (let j = -r; j <= r; j++) {
    for (let i = -r; i <= r; i++) {
      let n = 0,
        x = 0,
        y = 0,
        xx = 0,
        yy = 0,
        xy = 0,
        ax = 0,
        ay = 0
      for (let k = 0; k < count; k++) {
        const v = pixelAt(b, xs[k] + i, ys[k] + dir * j)
        if (!Number.isFinite(v)) continue
        if (n === 0) {
          ax = zs[k]
          ay = v
        }
        const u = zs[k] - ax,
          w = v - ay
        n++
        x += u
        y += w
        xx += u * u
        yy += w * w
        xy += u * w
      }
      if (n < Math.max(24, count * 0.65)) continue
      const a2 = xx - (x * x) / n,
        b2 = yy - (y * y) / n
      if (a2 <= 0 || b2 <= 0) continue
      const score = clamp((xy - (x * y) / n) / Math.sqrt(a2 * b2), -1, 1)
      if (!Number.isFinite(score)) continue
      scores[(j + r) * side + i + r] = score
      if (score > top) {
        top = score
        di = i
        dj = j
        pairs = n
      }
    }
    await tick(0.44 + (0.18 * (j + r + 1)) / side)
  }
  check(top >= 0.7, '匹配度不足，请调整范围或指定偏移')
  for (let y = -r; y <= r; y++)
    for (let x = -r; x <= r; x++) {
      if (x === di && y === dj) continue
      const k = (y + r) * side + x + r,
        s = scores[k]
      if (s < top - 0.001) continue
      const local =
        (x === -r || s >= scores[k - 1]) &&
        (x === r || s >= scores[k + 1]) &&
        (y === -r || s >= scores[k - side]) &&
        (y === r || s >= scores[k + side])
      check(!local && top - s > 1e-10, '基准匹配有多解，请加入更多特征或指定偏移')
    }
  check(Math.abs(di) < r && Math.abs(dj) < r, '匹配触及搜索边界，请增大半径或微调偏移')
  return { dx: q.dx + di, dy: q.dy + dj, score: top, pairs, total: count }
}

export async function compare(
  engine: Engine,
  channel: Scalar,
  settings: Options,
  a: WindowData,
  peer: Peer,
  tick: Pace,
) {
  const matches = engine.groups.filter(g => groupLabel(g) === peer.name)
  check(matches.length === 1, '请在本次打开的数据中提供唯一的基准组')
  const id = matches[0].id
  const current = engine.active
  check(id !== current.id, '当前数据已是基准组')
  const ref = await engine.select({
    id,
    solo: current.solo,
    raw: current.raw,
    mode: current.textMode,
    interpret: current.canReinterpret ? channel : undefined,
  })
  const ds = ref.active,
    n = lineCount(ds)
  check(
    ds.kind !== 'points' &&
      ds.kind !== 'profile' &&
      ds.defaults[channel] &&
      ds.cols === current.cols &&
      ds.defaults[channel]?.type === current.defaults[channel]?.type &&
      ds.defaults[channel]?.rgb === current.defaults[channel]?.rgb,
    '基准组的通道、列数或数据类型不符',
  )
  if (channel === 'height')
    check(ds.axis === current.axis && ds.paired === current.paired, '基准组高度坐标不符')
  const refSettings = {
    ...ds.defaults,
    offset: ds.presets ? ds.defaults.offset : settings.offset,
    missing: settings.missing,
    floor: settings.floor,
    ceiling: settings.ceiling,
  }
  const b = await readWindow(ref, bounds(ds, a.box, peer), channel, refSettings, {
    limit: 12_000_000,
    tick,
    from: 0.24,
    to: 0.44,
  })
  const result = peer.radius
    ? await align(a, b, peer, n, tick)
    : { dx: peer.dx, dy: peer.dy, score: null, pairs: 0, total: 0 }
  const match: Match = {
    ...peer,
    ...result,
    refFirst: ds.first,
    refLines: n,
    refRows: ds.rows,
    stream: !!ds.streamLines,
    refLag: channel === 'height' ? refSettings.offset : 0,
  }
  const base = (x: number, y: number) =>
    pixelAt(b, x + a.box.left + match.dx, otherLine(y + a.box.top, match, n))
  return { base, match }
}

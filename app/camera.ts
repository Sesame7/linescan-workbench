import { clamp, check, type Dataset, type Cloud, type Options } from './model.ts'
import { colorIndex, colorTable } from './palette.ts'
import type { XY } from './view.ts'

export interface Pose {
  matrix: Float32Array
  cx: number
  cy: number
  w: number
  h: number
  scale: number
  size: number
}
export type Preset = 'front' | 'top' | 'angle'
export interface CameraView {
  /** Clockwise quarter turns around the scan's Z axis before orbiting. */
  turn?: number
  yaw: number
  pitch: number
  zoom: number
  view: Preset | ''
  centerX: number
  centerY: number
  fitW: number
  fitH: number
}
export function checkedCamera(raw: CameraView): CameraView {
  check(raw && typeof raw === 'object', '缺少三维视角')
  const { yaw, pitch, zoom, view, centerX, centerY, fitW, fitH } = raw
  const turn = raw.turn === undefined ? 0 : raw.turn
  check(
    [yaw, pitch, zoom, centerX, centerY, fitW, fitH].every(
      n => Number.isFinite(n) && Math.abs(n) < 1e9,
    ) &&
      [0, 1, 2, 3].includes(turn) &&
      Math.abs(pitch) <= Math.PI / 2 &&
      zoom >= 0.07 &&
      zoom <= 80 &&
      fitW >= 0.04 &&
      fitH >= 0.04 &&
      fitW < 16 &&
      fitH < 16 &&
      ['', 'front', 'top', 'angle'].includes(view),
    '三维视角无效',
  )
  return { yaw, pitch, zoom, view, centerX, centerY, fitW, fitH, ...(turn && { turn }) }
}
/** Keep world coordinates in doubles until after centering, including survey-scale XYZ. */
export function positions(cloud: Cloud, ds: Dataset, opts: Options) {
  return layout(cloud, ds, opts).vertices
}
export function layout(cloud: Pick<Cloud, 'xyz'>, ds: Dataset, opts: Options) {
  const src = cloud.xyz,
    n = src.length
  const p = new Float32Array(n)
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity,
    z0 = Infinity,
    z1 = -Infinity
  for (let i = 0; i < n; i += 3) {
    const x = src[i],
      y = src[i + 1],
      z = src[i + 2]
    x0 = Math.min(x, x0)
    x1 = Math.max(x, x1)
    y0 = Math.min(y, y0)
    y1 = Math.max(y, y1)
    z0 = Math.min(z, z0)
    z1 = Math.max(z, z1)
  }
  let span = Math.max(x1 - x0, y1 - y0, z1 - z0)
  check(Number.isFinite(span), '坐标跨度超出显示范围')
  span = span || 1
  const cx = x0 + (x1 - x0) / 2,
    cy = y0 + (y1 - y0) / 2,
    cz = z0 + (z1 - z0) / 2
  const grid = ds.kind !== 'points'
  const signX = ds.paired && (ds.presets || ds.cut?.flippedX) && grid ? -1 : 1
  const signY = opts.reverse && grid ? -1 : 1
  const signZ = ds.paired && grid ? -1 : 1
  for (let i = 0; i < n; i += 3) {
    const x = ((src[i] - cx) / span) * signX,
      y = ((src[i + 1] - cy) / span) * signY
    p[i] = opts.scan && grid ? y : x
    p[i + 1] = opts.scan && grid ? -x : grid ? -y : y
    p[i + 2] = ((src[i + 2] - cz) / span) * signZ
  }
  // Reuse the identical source frame for synthetic vertices such as a fitted box.
  const point = (x: number, y: number, z: number) => {
    const u = ((x - cx) / span) * signX,
      v = ((y - cy) / span) * signY
    return [
      opts.scan && grid ? v : u,
      opts.scan && grid ? -u : grid ? -v : v,
      ((z - cz) / span) * signZ,
    ] as const
  }
  return { vertices: p, point }
}
export function paintCloud(
  cloud: Cloud,
  opts: Options,
  useRGB: boolean,
  intensity?: Options['intensity'],
) {
  const palette = colorTable(opts.palette)
  const st = intensity ??
    opts.height ?? {
      low: cloud.low,
      high: cloud.high,
      gamma: 1,
      type: 'Z',
      rgb: false,
      min: cloud.low,
      max: cloud.high,
    }
  if (cloud.rgb && useRGB) return cloud.rgb
  const colors = new Uint8ClampedArray(cloud.xyz.length)
  if (useRGB && cloud.texture && opts.image) {
    const { samples, channels, inverted } = cloud.texture
    const image = opts.image
    const convert = (v: number) => (inverted ? 255 - colorIndex(v, image) : colorIndex(v, image))
    for (let i = 0, k = 0; i < colors.length; i += 3, k += channels) {
      if (!Number.isFinite(samples[k])) {
        colors[i] = 73
        colors[i + 1] = 101
        colors[i + 2] = 118
        continue
      }
      const first = convert(samples[k])
      colors[i] = first
      colors[i + 1] = channels === 3 ? convert(samples[k + 1]) : first
      colors[i + 2] = channels === 3 ? convert(samples[k + 2]) : first
    }
    return new Uint8Array(colors.buffer)
  }
  for (let i = 0; i < colors.length; i += 3) {
    const value = intensity ? cloud.intensity![i / 3] : cloud.xyz[i + 2]
    if (!Number.isFinite(value)) {
      colors[i] = 73
      colors[i + 1] = 101
      colors[i + 2] = 118
      continue
    }
    const k = colorIndex(value, st) * 3
    const l = cloud.light && opts.shade ? cloud.light[i / 3] / 160 : 1
    colors[i] = palette[k] * l
    colors[i + 1] = palette[k + 1] * l
    colors[i + 2] = palette[k + 2] * l
  }
  return new Uint8Array(colors.buffer)
}
export class Camera {
  turn = 0
  yaw = -0.36
  pitch = 0.38
  zoom = 1
  size = 1
  view: Preset | '' = 'angle'
  basis = new Float32Array(9)
  private fitW = 1
  private fitH = 1
  private centerX = 0
  private centerY = 0
  pivot?: readonly [number, number, number]
  private positions: Float32Array
  get vertices() {
    return this.positions
  }
  private used?: Uint8Array
  constructor(data: Float32Array, faces?: Uint32Array) {
    this.positions = data
    if (faces) {
      this.used = new Uint8Array(data.length / 3)
      for (let i = 0; i < faces.length; i++) this.used[faces[i]] = 1
    }
    this.rotate(0, 0, false)
    this.fit()
  }
  rotate(dx: number, dy: number, custom = true) {
    this.yaw += dx
    this.pitch = clamp(this.pitch + dy, -Math.PI / 2, Math.PI / 2)
    if (custom) this.view = ''
    const a = Math.cos(this.yaw),
      b = Math.sin(this.yaw),
      c = Math.cos(this.pitch),
      s = Math.sin(this.pitch)
    // At high magnification rotate around the selected feature, not the distant scan origin.
    const matrix = this.basis
    const project = (row: number) =>
      this.pivot
        ? matrix[row] * this.pivot[0] + matrix[row + 1] * this.pivot[1] + matrix[row + 2] * this.pivot[2]
        : 0
    const x = project(0),
      y = project(3)
    matrix.set([a, 0, b, s * b, c, -s * a, -b * c, s, a * c])
    // Postmultiply by a rotation about the original Z axis. This keeps the
    // same view basis for drawing, picking, annotations and the axis triad.
    for (let i = 0; i < this.turn; i++)
      for (const row of [0, 3, 6]) {
        const old = matrix[row]
        matrix[row] = -matrix[row + 1]
        matrix[row + 1] = old
      }
    this.centerX += project(0) - x
    this.centerY += project(3) - y
  }
  face(n?: { x: number; y: number; z: number }) {
    this.turn = 0
    this.preset('front')
    if (n) {
      this.yaw = -Math.atan2(n.x, n.z)
      this.pitch = Math.asin(clamp(n.y, -1, 1))
      this.rotate(0, 0, false)
      this.fit()
    }
  }
  orient(turn: number) {
    check([0, 1, 2, 3].includes(turn), '视图方向无效')
    this.turn = turn
    this.rotate(0, 0, false)
    this.fit()
  }
  fitLongAxis(w: number, h: number) {
    if (w <= 0 || h <= 0 || this.turn || this.view !== 'angle') return
    const tall = w > 1.25 * h && this.fitH > 2 * this.fitW
    const wide = h > 1.25 * w && this.fitW > 2 * this.fitH
    if (!tall && !wide) return
    const previous = this.fitScale(w, h)
    this.orient(tall ? 1 : 3)
    if (this.fitScale(w, h) < previous * 1.2) this.orient(0)
  }
  preset(type: Preset) {
    this.yaw = type === 'angle' ? -0.36 : 0
    this.pitch = type === 'angle' ? 0.38 : type === 'top' ? Math.PI / 2 : 0
    this.view = type
    this.rotate(0, 0, false)
    this.fit()
  }
  fit() {
    const p = this.positions,
      m = this.basis
    let minx = Infinity,
      miny = Infinity,
      maxx = -Infinity,
      maxy = -Infinity
    for (let i = 0; i < p.length; i += 3) {
      if (this.used && !this.used[i / 3]) continue
      const u = p[i] * m[0] + p[i + 1] * m[1] + p[i + 2] * m[2]
      const v = p[i] * m[3] + p[i + 1] * m[4] + p[i + 2] * m[5]
      minx = Math.min(u, minx)
      maxx = Math.max(u, maxx)
      miny = Math.min(v, miny)
      maxy = Math.max(v, maxy)
    }
    this.fitW = Math.max(0.04, maxx - minx)
    this.fitH = Math.max(0.04, maxy - miny)
    this.centerX = (minx + maxx) / 2
    this.centerY = (miny + maxy) / 2
    this.zoom = 1
    this.pivot = undefined
  }
  private fitScale(w: number, h: number) {
    return Math.min((w * 0.91) / this.fitW, (h * 0.85) / this.fitH)
  }
  snapshot() {
    const { yaw, pitch, zoom, view, centerX, centerY, fitW, fitH } = this
    return {
      yaw,
      pitch,
      zoom,
      view,
      centerX,
      centerY,
      fitW,
      fitH,
      ...(this.turn && { turn: this.turn }),
    }
  }
  restore(state: CameraView) {
    this.pivot = undefined
    Object.assign(this, { turn: 0 }, checkedCamera(state))
    this.rotate(0, 0, false)
  }
  // Keep the target in projected cloud units so resizing a panel preserves the point at center.
  pan(dx: number, dy: number, w: number, h: number) {
    const scale = this.fitScale(w, h) * this.zoom
    if (!scale) return
    this.centerX -= dx / scale
    this.centerY += dy / scale
  }
  zoomAt(ratio: number, w: number, h: number, pt?: XY) {
    const next = clamp(ratio * this.zoom, 0.07, 80)
    if (pt && w && h) {
      const shift = (1 / this.zoom - 1 / next) / this.fitScale(w, h)
      this.centerX += (pt.x - w / 2) * shift
      this.centerY -= (pt.y - h / 2) * shift
    }
    this.zoom = next
  }
  pose(w: number, h: number): Pose {
    const fit = this.fitScale(w, h)
    const scale = fit * this.zoom
    const density = Math.sqrt(
      Math.max(0, (this.fitW * this.fitH * fit ** 2) / (this.positions.length / 3)),
    )
    return {
      matrix: this.basis,
      cx: w / 2 - this.centerX * scale,
      cy: h / 2 + this.centerY * scale,
      w,
      h,
      scale,
      size: clamp(density * 2.4 * Math.pow(this.zoom, 0.64), 1.8, 8) * this.size,
    }
  }
  project(index: number, pose: Pose): XY {
    const i = index * 3,
      m = pose.matrix,
      p = this.positions
    return {
      x: pose.cx + (p[i] * m[0] + p[i + 1] * m[1] + p[i + 2] * m[2]) * pose.scale,
      y: pose.cy - (p[i] * m[3] + p[i + 1] * m[4] + p[i + 2] * m[5]) * pose.scale,
    }
  }
  projectPoint([x, y, z]: readonly [number, number, number], pose: Pose): XY {
    const m = pose.matrix
    return {
      x: pose.cx + (x * m[0] + y * m[1] + z * m[2]) * pose.scale,
      y: pose.cy - (x * m[3] + y * m[4] + z * m[5]) * pose.scale,
    }
  }
  matchAngle(other: Camera) {
    this.turn = other.turn
    this.yaw = other.yaw
    this.pitch = other.pitch
    this.view = other.view
    this.rotate(0, 0, false)
    this.fit()
  }
  pick(point: XY, pose: Pose) {
    const p = this.positions,
      m = pose.matrix
    const u = (point.x - pose.cx) / pose.scale,
      v = (pose.cy - point.y) / pose.scale
    const radius = Math.max(pose.size / 2, 1.2) / pose.scale
    const slack = Math.max(radius, 5 / pose.scale)
    let best = -1,
      limit = slack ** 2,
      depth = -Infinity
    for (let i = 0; i < p.length; i += 3) {
      if (this.used && !this.used[i / 3]) continue
      const a = p[i] * m[0] + p[i + 1] * m[1] + p[i + 2] * m[2] - u
      if (Math.abs(a) > slack) continue
      const b = p[i] * m[3] + p[i + 1] * m[4] + p[i + 2] * m[5] - v
      const d2 = a * a + b * b
      if (d2 > limit) continue
      const z = p[i] * m[6] + p[i + 1] * m[7] + p[i + 2] * m[8]
      if (d2 <= radius * radius) {
        if (z <= depth) continue
        depth = z
        limit = radius * radius
      } else limit = d2
      best = i / 3
    }
    return best
  }
}

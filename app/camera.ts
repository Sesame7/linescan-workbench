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
/** Keep world coordinates in doubles until after centering, including survey-scale XYZ. */
export function positions(cloud: Cloud, ds: Dataset, opts: Options) {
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
  const signX = ds.paired && !!ds.presets && grid ? -1 : 1
  const signY = opts.reverse && grid ? -1 : 1
  const signZ = ds.paired && grid ? -1 : 1
  for (let i = 0; i < n; i += 3) {
    const x = ((src[i] - cx) / span) * signX,
      y = ((src[i + 1] - cy) / span) * signY
    p[i] = opts.scan && grid ? y : x
    p[i + 1] = opts.scan && grid ? -x : grid ? -y : y
    p[i + 2] = ((src[i + 2] - cz) / span) * signZ
  }
  return p
}
export function paintCloud(cloud: Cloud, opts: Options, useRGB: boolean) {
  const palette = colorTable(opts.palette)
  const st = opts.height ?? {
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
    const k = colorIndex(cloud.xyz[i + 2], st) * 3
    const l = cloud.light && opts.shade ? cloud.light[i / 3] / 160 : 1
    colors[i] = palette[k] * l
    colors[i + 1] = palette[k + 1] * l
    colors[i + 2] = palette[k + 2] * l
  }
  return new Uint8Array(colors.buffer)
}
export class Camera {
  yaw = -0.36
  pitch = 0.38
  zoom = 1
  panX = 0
  panY = 0
  size = 1
  view: Preset | '' = 'angle'
  basis = new Float32Array(9)
  private fitW = 1
  private fitH = 1
  private centerX = 0
  private centerY = 0
  private positions: Float32Array
  get vertices() {
    return this.positions
  }
  constructor(data: Float32Array) {
    this.positions = data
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
    this.basis.set([a, 0, b, s * b, c, -s * a, -b * c, s, a * c])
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
    this.panX = 0
    this.panY = 0
  }
  zoomAt(ratio: number, w: number, h: number, pt?: XY) {
    const next = clamp(ratio * this.zoom, 0.07, 80)
    const x = (pt?.x ?? w / 2) - w / 2,
      y = (pt?.y ?? h / 2) - h / 2
    this.panX = x + ((this.panX - x) * next) / this.zoom
    this.panY = y + ((this.panY - y) * next) / this.zoom
    this.zoom = next
  }
  pose(w: number, h: number): Pose {
    const fit = Math.min((w * 0.91) / this.fitW, (h * 0.85) / this.fitH)
    const scale = fit * this.zoom
    const density = Math.sqrt(
      Math.max(0, (this.fitW * this.fitH * fit ** 2) / (this.positions.length / 3)),
    )
    return {
      matrix: this.basis,
      cx: w / 2 + this.panX - this.centerX * scale,
      cy: h / 2 + this.panY + this.centerY * scale,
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

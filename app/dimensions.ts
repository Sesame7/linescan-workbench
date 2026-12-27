import type { XYZ, PlaneResult, Residuals } from './geometry.ts'
import { angleAt, delta, fitCircle, fitLine, fitPlane, polygon, separation } from './geometry.ts'
import type { XY } from './view.ts'
import type { Axes, Scale } from './scale.ts'
import { check } from './model.ts'
import { minimumBand } from './straightness.ts'
import { minimumSlab } from './slab.ts'
import { assessPlane, type Assessment, type FlatnessRule } from './flatness.ts'

export interface Reading {
  group?: 'details' | 'export'
  name: string
  value: number
  unit: string
  extra?: boolean
}
export interface Result {
  plane?: PlaneResult
  assessment?: Assessment
  readings: Reading[]
  line?: [XY, XY]
  circle?: { center: XY; radius: number }
}
export function metric(name: string, value: number, unit = '', extra = false): Reading {
  check(Number.isFinite(value), '测量结果超出计算范围')
  return { name, value, unit, extra }
}
/** A one-axis reference suffices for a segment parallel to that axis.
 * For an oblique segment the distance stays in pixels until both are known. */
export function gridDistance(a: XY, b: XY, s: Scale): Result {
  const dx = b.x - a.x,
    dy = b.y - a.y
  const complete = (!dx || s.column) && (!dy || s.pitch)
  const x = dx * (s.column ?? 1),
    y = dy * (s.pitch ?? 1)
  return {
    readings: [
      metric('距离', complete ? Math.hypot(x, y) : Math.hypot(dx, dy), complete ? 'mm' : 'px'),
      metric('Δ列', x, s.column || complete ? 'mm' : 'px'),
      metric('Δ行', y, s.pitch || complete ? 'mm' : 'px'),
    ],
  }
}
export function residuals(f: Residuals, unit: string) {
  return [
    metric('残差峰谷', f.pv, unit),
    metric('RMS', f.rms, unit),
    metric('最小残差', f.min, unit, true),
    metric('最大残差', f.max, unit, true),
    metric('有效点', f.count, '点', true),
  ]
}
export function planeReadings(
  f: PlaneResult,
  unit: string,
  leveled = false,
  rule?: FlatnessRule,
): Result {
  const values = residuals(f, unit)
  values.pop()
  // Exactly three noncollinear points define a plane but cannot assess form error.
  if (f.count === 3) for (const item of values) item.extra = true
  const inclination =
    (Math.atan2(Math.hypot(f.normal.x, f.normal.y), Math.abs(f.normal.z)) * 180) / Math.PI
  const zone = f.slab
  const component = (name: string, value: number, u = '') => ({
    ...metric(name, value, u, true),
    group: 'details' as const,
  })
  const fit = [...values, metric('倾角', inclination, '°', f.count > 3)]
  if (rule) for (const item of fit) item.group = 'details'
  return {
    plane: f,
    assessment: rule ? assessPlane(f, rule) : undefined,
    readings: [
      ...fit,
      metric('有效点', f.count, '点'),
      metric('总数', f.total, '点', true),
      ...(zone
        ? [
            metric(zone.resolved ? '最小区域宽度' : '区域宽度上界', zone.width, unit, true),
            {
              ...metric('区域宽度下界', zone.lower, unit, true),
              group: zone.resolved ? ('export' as const) : undefined,
            },
            metric('两法向夹角', zone.deviation, '°', true),
            ...(!zone.contacts
              ? [metric('低侧测点', zone.low + 1, '', true), metric('高侧测点', zone.high + 1, '', true)]
              : []),
            ...(['x', 'y', 'z'] as const).map((axis, i) =>
              component('区域法向量 ' + (leveled ? 'UVH'[i] : axis.toUpperCase()), zone.normal[axis]),
            ),
          ]
        : []),
      ...(['x', 'y', 'z'] as const).flatMap((axis, i) => {
        const name = leveled ? 'UVH'[i] : axis.toUpperCase()
        return [
          component('中心 ' + name, f.center[axis], unit),
          component('法向量 ' + name, f.normal[axis]),
        ]
      }),
    ],
  }
}
export type GeometryTool =
  | 'distance'
  | 'angle'
  | 'area'
  | 'line'
  | 'circle'
  | 'space'
  | 'deltaZ'
  | 'plane'
export function geometry(tool: GeometryTool, points: XYZ[], axes: Axes, zName = 'Z'): Result {
  const { unit } = axes
  const p = points.map(v => ({ x: v.x * axes.x, y: v.y * axes.y, z: v.z * axes.z }))
  const [a, b, c] = p
  check(!!a && !!b, '至少需要两个测点')
  switch (tool) {
    case 'distance':
    case 'space':
    case 'deltaZ': {
      const d = delta(a, b)
      const dist = metric('距离', separation(a, b), unit)
      const height = metric('Δ' + zName, d.z, unit)
      if (tool === 'deltaZ') return { readings: [height] }
      return {
        readings: [
          dist,
          ...(tool === 'space' ? [height] : []),
          metric(tool === 'space' ? (zName === 'H' ? 'ΔU' : 'ΔX') : 'Δ列', d.x, unit, tool === 'space'),
          metric(tool === 'space' ? (zName === 'H' ? 'ΔV' : 'ΔY') : 'Δ行', d.y, unit, tool === 'space'),
        ],
      }
    }
    case 'angle':
      check(c, '角度需要三个点')
      return {
        readings: [
          metric('角度', angleAt(a, b, c), '°'),
          metric('边长 AB', separation(a, b), unit, true),
          metric('边长 BC', separation(b, c), unit, true),
        ],
      }
    case 'area': {
      const poly = polygon(p)
      return { readings: [metric('面积', poly.area, unit + '²'), metric('周长', poly.perimeter, unit)] }
    }
    case 'line': {
      const fit = fitLine(p)
      const errors = residuals(fit, unit)
      if (fit.count === 2) for (const item of errors) item.extra = true
      if (fit.count > 2) errors.push(metric('最小区域宽度', minimumBand(p).width, unit, true))
      return {
        readings: [
          metric('倾角', fit.angle, '°'),
          ...errors,
          metric('长度', fit.span, unit, fit.count > 2),
        ],
        line: [fit.a, fit.b],
      }
    }
    case 'circle': {
      const fit = fitCircle(p)
      return {
        readings: [
          metric('直径', 2 * fit.radius, unit),
          metric('半径', fit.radius, unit),
          ...residuals(fit, unit).map(m => ({ ...m, extra: m.name !== 'RMS' || fit.count === 3 })),
          metric('圆心 X', fit.center.x, unit, true),
          metric('圆心 Y', fit.center.y, unit, true),
        ],
        circle: fit,
      }
    }
    case 'plane': {
      const fit = fitPlane(p)
      if (p.length > 3)
        fit.slab = minimumSlab(Float64Array.from(p.flatMap(v => [v.x, v.y, v.z])), fit.normal)
      return planeReadings(fit, unit, zName === 'H')
    }
  }
}

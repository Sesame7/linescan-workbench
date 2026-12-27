import type { Engine } from './data.ts'
import { readWindow, pace, type Progress } from './window.ts'
import { profileBase } from './background.ts'
import { contourOptions, maxKnots } from './contour.ts'
import { check, type Bounds, type Options } from './model.ts'

// A median by column is meaningful only on a fixed sampling grid. Reuse
// the surface tool's full-resolution window and in-place median selector.
export async function contourReference(
  e: Engine,
  { box, settings }: { box: Bounds; settings: Options },
  progress?: Progress,
) {
  const { left, right, top, bottom } = box
  check(right - left >= 3 && right - left <= maxKnots, '参考截面需要 3 到 4,096 列')
  check(bottom - top >= 3, '区间中位至少需要三行')
  const tick = pace(progress)
  const a = await readWindow(e, box, 'height', settings, {
    coordinates: true,
    limit: 4_000_000,
    tick,
    to: 0.25,
  })
  const at = await profileBase(a, false, tick, Math.max(3, Math.floor(a.height / 2) + 1))
  const x: number[] = [],
    z: number[] = []
  for (let col = 0; col < a.width; col++) {
    const v = at(col, 0)
    check(Number.isFinite(v), '第 ' + (col + left) + ' 列的有效行需过半且不少于 3 行')
    z.push(v)
    if (a.x) {
      let p: number | undefined
      for (let i = col; i < a.x.length; i += a.width) {
        if (!Number.isFinite(a.data[i])) continue
        p ??= a.x[i]
        check(p === a.x[i], '同列实测 X 有变化，请用单行参考或导入 CSV')
      }
      x.push(p!)
    } else x.push(col + left)
    if ((col & 63) === 63) await tick(0.6 + (0.4 * (col + 1)) / a.width)
  }
  return contourOptions({ axis: a.x ? 'x' : 'column', x, z, center: false, line: top, end: bottom })
}

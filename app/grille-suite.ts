import { BANDS, grille } from './analysis.ts'
import { type Dataset } from './model.ts'
import { defaultPattern } from './pattern.ts'
import { makePlan } from './plan.ts'
import { suiteOf, type Item } from './suite.ts'

/** Illustrative thresholds for these two known vehicle captures only.
 * The peak detector is blind to both the expected count and reference pitch. */
export function hasGrilles(ds: Dataset) {
  return !!(grille(ds, 'left', BANDS[0]) && grille(ds, 'right', BANDS[0]))
}
export function grilleSuite(ds: Dataset) {
  if (!hasGrilles(ds)) return
  const tasks: Item[] = []
  for (const side of ['left', 'right'] as const)
    for (const center of BANDS) {
      const box = grille(ds, side, center)!
      const rule = { ...defaultPattern(true), count: 30, weak: 1, pitch: 120, tolerance: 5 }
      const action = {
        kind: 'pattern' as const,
        spec: { channel: 'image' as const, sampleBand: true, box, rule },
      }
      tasks.push({
        name: (side === 'left' ? '左' : '右') + '格栅 · 列 ' + center,
        plan: makePlan(ds, ds.defaults, {}, action),
      })
    }
  return suiteOf(ds.presets.toUpperCase() + ' 格栅示例', tasks)
}

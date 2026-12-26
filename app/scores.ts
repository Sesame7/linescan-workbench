/** Store counts, not pixel maps, in portable batch history. */
export interface PixelCounts {
  hit: number
  extra: number
  missed: number
  clear: number
  unknown: number
  unknownTarget: number
}
export function scorePixels({ hit, extra, missed }: PixelCounts) {
  const rate = (n: number) => (n ? hit / n : undefined)
  return { precision: rate(hit + extra), recall: rate(hit + missed), iou: rate(hit + extra + missed) }
}
export const scoreColumns = [
  'hit_pixels',
  'false_positive_pixels',
  'false_negative_pixels',
  'true_negative_pixels',
  'unknown_pixels',
  'unknown_foreground',
  'precision',
  'recall',
  'iou',
]
export function scoreCells(o?: PixelCounts) {
  if (!o) return Array<number | undefined>(scoreColumns.length).fill(undefined)
  const { precision, recall, iou } = scorePixels(o)
  return [o.hit, o.extra, o.missed, o.clear, o.unknown, o.unknownTarget, precision, recall, iou]
}
export function countsOf(o?: PixelCounts) {
  if (!o) return
  const { hit, extra, missed, clear, unknown, unknownTarget } = o
  return { hit, extra, missed, clear, unknown, unknownTarget }
}
export type ReviewFilter = 'unmatched' | 'alarm'
// An image with only unmeasured foreground is never an unlabelled negative.
export function imageResult(o?: PixelCounts) {
  if (!o) return
  if (o.hit) return 'matched'
  if (o.missed) return 'unmatched'
  if (o.unknownTarget || !(o.extra + o.clear)) return 'unscored'
  return o.extra ? 'alarm' : 'empty'
}

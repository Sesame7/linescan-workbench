/** A hull of source indices, for point selections, profiles and ordered scans.
 * Already sorted scan lines need no materialised copy of their coordinates. */
export type Axis = (index: number) => number
export function convex(x: Axis, y: Axis, ids: Uint32Array, ordered = false) {
  if (!ordered) ids.sort((i, j) => x(i) - x(j) || y(i) - y(j))
  const h = new Uint32Array(ids.length * 2)
  let n = 0
  const same = (i: number, j: number) => x(i) === x(j) && y(i) === y(j)
  const push = (k: number, limit: number) => {
    while (n > limit) {
      const a = h[n - 2],
        b = h[n - 1]
      if ((x(b) - x(a)) * (y(k) - y(a)) > (y(b) - y(a)) * (x(k) - x(a))) break
      n--
    }
    h[n++] = k
  }
  for (let i = 0; i < ids.length; i++) if (!i || !same(ids[i], ids[i - 1])) push(ids[i], 1)
  if (n < 2) return h.subarray(0, n)
  const half = n
  for (let i = ids.length - 2; i >= 0; i--) if (!same(ids[i], ids[i + 1])) push(ids[i], half)
  return h.subarray(0, n - 1)
}

export const sequence = (n: number) => Uint32Array.from({ length: n }, (_, i) => i)
export const pointHull = (p: { x: number; y: number }[]) =>
  convex(
    i => p[i].x,
    i => p[i].y,
    sequence(p.length),
  )

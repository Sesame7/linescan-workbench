/** Least squares in acquisition order. Keeping the original abscissa across
 * holes is important: neighboring valid samples need not be one row apart. */
export function longitudinal(values: Float64Array, include: (index: number) => boolean) {
  const residuals = new Float64Array(values.length).fill(NaN)
  let anchor = 0,
    n = 0,
    x = 0,
    y = 0,
    xx = 0,
    xy = 0
  for (let i = 0; i < values.length; i++)
    if (Number.isFinite(values[i]) && include(i)) {
      if (!n) anchor = values[i]
      const v = values[i] - anchor
      const dx = i - x
      x += dx / ++n
      y += (v - y) / n
      xx += dx * (i - x)
      xy += dx * (v - y)
    }
  if (n < 3 || xx <= 0 || !Number.isFinite(xy)) return { residuals, slope: NaN, intercept: NaN }
  const slope = xy / xx,
    intercept = anchor + (y - slope * x)
  for (let i = 0; i < values.length; i++)
    if (Number.isFinite(values[i]) && include(i)) {
      const fit = y + slope * (i - x)
      const v = values[i] - anchor
      const tol =
        Number.EPSILON * 16 * Math.max(Math.abs(v), Math.abs(fit), Math.abs(y), Math.abs(slope * x))
      residuals[i] = Math.abs(v - fit) <= tol ? 0 : v - fit
    }
  return { residuals, slope, intercept }
}

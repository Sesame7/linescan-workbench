import type { Bounds } from './model.ts'
import type { Viewport } from './view.ts'

/** Project a raster in source order. Split elongated scans into tiles so neither
 * canvas dimension depends on the full number of recorded lines. */
export function rasterLayer(
  box: Bounds,
  pixel: (data: Uint8ClampedArray, offset: number, index: number) => void,
) {
  const w = box.right - box.left
  const tiles: { left: number; top: number; el: HTMLCanvasElement }[] = []
  for (let top = box.top; top < box.bottom; top += 4096)
    for (let left = box.left; left < box.right; left += 4096) {
      const el = document.createElement('canvas')
      el.width = Math.min(4096, box.right - left)
      el.height = Math.min(4096, box.bottom - top)
      const ctx = el.getContext('2d')!
      const image = ctx.createImageData(el.width, el.height)
      for (let y = 0, k = 0; y < el.height; y++) {
        const start = (y + top - box.top) * w + left - box.left
        for (let x = 0; x < el.width; x++, k += 4) pixel(image.data, k, start + x)
      }
      ctx.putImageData(image, 0, 0)
      tiles.push({ left, top, el })
    }
  return (ctx: CanvasRenderingContext2D, v: Viewport) => {
    const { scale: s, scan, direction } = v
    const area = v.area
    for (const { left, top, el } of tiles) {
      if (
        left + el.width <= area.left ||
        left >= area.right ||
        top + el.height <= area.top ||
        top >= area.bottom
      )
        continue
      const origin = v.to(top, left)
      ctx.save()
      ctx.translate(origin.x, origin.y)
      if (scan) ctx.transform(0, s, direction * s, 0, 0, 0)
      else ctx.scale(s, direction * s)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(el, 0, 0)
      ctx.restore()
    }
  }
}
export function outline(
  ctx: CanvasRenderingContext2D,
  v: Viewport,
  b: Bounds,
  color: string,
  extra = 0,
) {
  const a = v.to(b.top, b.left),
    z = v.to(b.bottom, b.right)
  const x = Math.min(a.x, z.x),
    y = Math.min(a.y, z.y)
  const w = Math.abs(z.x - a.x),
    h = Math.abs(z.y - a.y)
  ctx.strokeStyle = color
  ctx.strokeRect(x - extra, y - extra, w + 2 * extra, h + 2 * extra)
}

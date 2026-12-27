import type { Camera } from './camera.ts'
import { gesture, type XY } from './view.ts'
import { clamp } from './model.ts'

/** Identical orbit, pan, wheel and pinch behavior in every point viewport. */
export function orbit(
  surface: HTMLCanvasElement,
  signal: AbortSignal,
  camera: () => Camera | undefined,
  refresh: () => void,
  actions: {
    start?: () => void
    hover?: (p: XY) => void
    finish: (p: XY, click: boolean, moved: boolean) => void
    leave?: () => void
  },
) {
  let pan = false
  function zoom(ratio: number, p: XY) {
    camera()?.zoomAt(ratio, surface.clientWidth, surface.clientHeight, p)
    refresh()
  }
  gesture(surface, signal, {
    start: (_, e) => {
      pan = e.button !== 0 || e.shiftKey
      actions.start?.()
    },
    drag: (p, prev) => {
      const dx = p.x - prev.x,
        dy = p.y - prev.y,
        c = camera()
      if (!c) return
      if (pan) c.pan(dx, dy, surface.clientWidth, surface.clientHeight)
      else c.rotate(dx * 0.006, -dy * 0.006)
      refresh()
    },
    wheel: (d, p) => zoom(Math.exp(-clamp(d, -420, 420) * 0.0017), p),
    pinch: (ratio, p, delta) => {
      camera()?.pan(delta.x, delta.y, surface.clientWidth, surface.clientHeight)
      zoom(ratio, p)
    },
    hover: actions.hover,
    leave: actions.leave,
    finish: (p, moved, e) => actions.finish(p, !moved && e.button === 0 && !pan, moved),
  })
}

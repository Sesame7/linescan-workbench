import { PlaneMoments, signedDistance, type Plane } from './geometry.ts'
import { Camera, layout } from './camera.ts'
import { orbit } from './orbit.ts'
import { renderer } from './renderer.ts'
import { setupCanvas, icon } from './ui.ts'
import type { Workspace } from './workspace.ts'
import type { Vec } from './rigid.ts'
import { pinDots } from './tiles.ts'

export type Marker = { point: Vec; label?: string }
/** Independent preview tones use distance from the dominant plane to keep
 * features visible on inclined plates. Never used for correspondence. */
export function previewTints(xyz: Float64Array) {
  const moments = new PlaneMoments()
  for (let i = 0; i < xyz.length; i += 3) moments.add(xyz[i], xyz[i + 1], xyz[i + 2])
  let plane: Plane | undefined
  try {
    plane = moments.solve()
  } catch {}
  const a = new Float64Array(xyz.length / 3)
  for (let j = 0; j < a.length; j++) {
    const i = 3 * j
    a[j] = plane ? signedDistance(plane, xyz[i], xyz[i + 1], xyz[i + 2]) : xyz[i + 2]
  }
  const ordered = a.slice().sort()
  const first = ordered[Math.floor(0.01 * a.length)],
    last = ordered[Math.floor(0.99 * a.length)]
  const color = new Uint8ClampedArray(xyz.length)
  for (let j = 0; j < a.length; j++) {
    const z = last > first ? Math.max(0, Math.min(1, (a[j] - first) / (last - first))) : 0.5
    color[3 * j] = 49 + 179 * z
    color[3 * j + 1] = 134 + 100 * z
    color[3 * j + 2] = 164 + 51 * z
  }
  return { colors: new Uint8Array(color.buffer), normal: plane?.normal }
}
export function pairLayout(ws: Workspace, xyz: Float64Array) {
  return layout({ xyz }, ws.ds, ws.settings)
}
export function pairPane(
  host: HTMLElement,
  signal: AbortSignal,
  label: string,
  onPoint: (index: number) => void,
) {
  host.innerHTML = `<canvas class="pairSurface" tabindex="0"></canvas><canvas class="pairMarks" aria-hidden="true"></canvas>
 <div class="pairHead"><span></span><button class="pairTop">正视</button><button class="pairReset icon" title="适应画面" aria-label="适应画面">${icon('fit')}</button></div>`
  const c = host.querySelector<HTMLCanvasElement>('.pairSurface')!
  c.setAttribute('aria-label', label)
  const overlay = host.querySelector<HTMLCanvasElement>('.pairMarks')!
  const title = host.querySelector('span')!
  const top = host.querySelector<HTMLButtonElement>('.pairTop')!
  const reset = host.querySelector<HTMLButtonElement>('.pairReset')!
  const plot = renderer(c)
  let camera: Camera | undefined, face: Plane['normal'] | undefined
  let project: ReturnType<typeof layout>['point']
  let marks: Marker[] = []
  let pending = 0
  function refresh() {
    if (pending || signal.aborted) return
    pending = requestAnimationFrame(() => {
      pending = 0
      if (!camera || !c.clientWidth || !c.clientHeight) return
      const { ctx, w, h } = setupCanvas(overlay)
      ctx.clearRect(0, 0, w, h)
      const pose = camera.pose(w, h)
      plot.draw(pose)
      top.textContent = camera.view === 'front' ? '斜视' : face ? '正视' : 'XY'
      top.title = camera.view === 'front' ? '返回斜视' : face ? '沿拟合平面法向观察' : '沿 Z 轴观察'
      const points = marks.map(m => camera!.projectPoint(project(...m.point), pose))
      if (points.length === 2 && !marks[0].label) {
        ctx.strokeStyle = '#ffc769'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(points[0].x, points[0].y)
        ctx.lineTo(points[1].x, points[1].y)
        ctx.stroke()
      }
      pinDots(ctx, points)
      ctx.font = 'bold 12px sans-serif'
      ctx.strokeStyle = '#172731'
      ctx.fillStyle = '#fff'
      ctx.lineWidth = 3
      for (const [i, { x, y }] of points.entries()) {
        const text = marks[i].label
        if (text) {
          ctx.strokeText(text, x + 7, y - 6)
          ctx.fillText(text, x + 7, y - 6)
        }
      }
    })
  }
  const observer = new ResizeObserver(refresh)
  observer.observe(c)
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect()
      cancelAnimationFrame(pending)
      plot.destroy()
    },
    { once: true },
  )
  orbit(c, signal, () => camera, refresh, {
    finish: (p, click) => {
      if (camera && click) onPoint(camera.pick(p, camera.pose(c.clientWidth, c.clientHeight)))
    },
  })
  function fit() {
    camera?.fit()
    refresh()
  }
  c.addEventListener('dblclick', fit, { signal })
  reset.onclick = fit
  top.onclick = () => {
    if (camera?.view === 'front') camera.preset('angle')
    else camera?.face(face)
    refresh()
  }
  return {
    update(
      desc: string,
      map: ReturnType<typeof layout>,
      colors: Uint8Array,
      start = 0,
      preserve = false,
      normal?: Plane['normal'],
    ) {
      face = normal
      title.textContent = title.title = desc
      const vertices = map.vertices.subarray(start, start + colors.length)
      const next = new Camera(vertices)
      if (preserve && camera) next.restore(camera.snapshot())
      project = map.point
      camera = next
      marks = []
      plot.update(vertices, colors)
      refresh()
    },
    mark(list: Marker[], locate = false) {
      marks = list
      if (locate && camera && marks.length) {
        const w = c.clientWidth,
          h = c.clientHeight
        camera.pivot = project(...marks[0].point)
        const { x, y } = camera.projectPoint(camera.pivot, camera.pose(w, h))
        camera.pan(w / 2 - x, h / 2 - y, w, h)
        camera.zoomAt(Math.max(1, 4 / camera.zoom), w, h)
      }
      refresh()
    },
  }
}

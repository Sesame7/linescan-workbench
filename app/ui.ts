import { clamp } from './model.ts'
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const q = <T extends HTMLElement = HTMLElement>(query: string, root: ParentNode = document) =>
  root.querySelector<T>(query)!
export const all = <T extends HTMLElement = HTMLElement>(query: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(query))
export const btn = (id: string) => $<HTMLButtonElement>(id)
export const input = (id: string) => $<HTMLInputElement>(id)
export const canvas = (id: string) => $<HTMLCanvasElement>(id)
/** Tie async form work to both the modal and the current data source. */
export function modalTask(dialog: HTMLDialogElement, parent: AbortSignal) {
  const controller = new AbortController()
  const close = () => {
    if (controller.signal.aborted) return
    controller.abort()
    parent.removeEventListener('abort', close)
    dialog.oncancel = null
    dialog.close()
    dialog.replaceChildren()
  }
  parent.addEventListener('abort', close, { once: true })
  dialog.oncancel = e => {
    e.preventDefault()
    close()
  }
  return { close, signal: controller.signal }
}
export const pressed = (el: HTMLElement, val: boolean) => el.setAttribute('aria-pressed', String(val))
export const esc = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
export function fmt(n?: number, d = 3) {
  if (n === undefined || !Number.isFinite(n)) return '—'
  if (n === 0) return '0'
  if (Math.abs(n) >= 1e8 || Math.abs(n) < 10 ** -d) return n.toExponential(3)
  return String(Number(n.toFixed(d)))
}
export function percentage(value?: number, digits = 1) {
  return value == null || !Number.isFinite(value) ? '—' : fmt(100 * value, digits) + '%'
}
export const comma = (n: number) => n.toLocaleString('en-US')
export function bytes(n: number) {
  const j = clamp(Math.floor(Math.log(Math.max(1, n)) / Math.log(1000)), 0, 3)
  return fmt(n / 1000 ** j, j > 1 ? 2 : 0) + ' ' + ['B', 'KB', 'MB', 'GB'][j]
}
const icons: Record<string, string> = {
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  edit: 'm5 15 11-11 4 4-11 11-5 1ZM14 6l4 4',
  tag: 'M3 4h9l9 9-8 8-10-10ZM8 8h.1',
  trend: 'M3 4v16h18M6 14l4-6 5 4 5-7',
  stream: 'M3 5v14M7 12h2l2-6 3 12 2-6h5',
  folder: 'M3 18V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1M3 18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-1.6l2-7.4H5z',
  folders:
    'M2.5 16.5V5A1.5 1.5 0 0 1 4 3.5h5l2 2h7M7.5 9H13l2 2h6.5v8.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1Z',
  file: 'M6 3h8l5 5v13H5V3h1m8 0v6h5M9 13h6m-6 4h4',
  next: 'm9 6 6 6-6 6',
  prev: 'm15 6-6 6 6 6',
  down: 'm6 9 6 6 6-6',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  wave: 'M2 15h4l3-9 4 13 3-8 2 4h4',
  roi: 'M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4M9 10h6v4H9z',
  table: 'M3 5h18v14H3zM3 10h18M3 14.5h18M9 10v9m6-9v9',
  inspect:
    'M14 4h5a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4m0-2h6v5H9zm-1 12 2.5 2.5L16 11',
  tune: 'M4 6h5m4 0h7m-16 6h10m4 0h2M4 18h2m4 0h10M13 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0m5 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0m-8 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4',
  close: 'M6 6l12 12M18 6 6 18',
  minus: 'M5 12h14',
  plus: 'M5 12h14m-7-7v14',
  fit: 'M3.5 9V4h5m7 0h5v5M3.5 15v5h5m7 0h5v-5',
  cloud: 'm12 2 9 5v10l-9 5-9-5V7l9-5Zm0 10L3 7m9 5 9-5m-9 5v10',
  layers: 'm12 3 10 5-10 5L2 8l10-5Zm-10 10 10 5 10-5M2 17l10 5 10-5',
  locate: 'M12 2v5m0 10v5M2 12h5m10 0h5m-3 0a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  eye: 'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  check: 'm5 12 5 5L20 6',
  ruler:
    'm3 15 12-12a1.4 1.4 0 0 1 2 0l4 4a1.4 1.4 0 0 1 0 2L9 21a1.4 1.4 0 0 1-2 0l-4-4a1.4 1.4 0 0 1 0-2Zm3-3 3 3m0-6 2 2m1-5 3 3',
  undo: 'm8 5-5 5 5 5M3 10h12a5 5 0 0 1 0 10h-3',
  erase:
    'M3 13 13 3a1.5 1.5 0 0 1 2 0l6 6a1.5 1.5 0 0 1 0 2L12 20H8l-5-5a1.5 1.5 0 0 1 0-2ZM7 9l8 8m-4 3h10',
  image: 'M3 5h18v14H3ZM3 16l5-5 6 6 3-3 4 4M15 9h.1',
  sample: 'm3 9 9-5 9 5-9 5-9-5Zm0 5 9 5 9-5',
}
export function icon(name: string) {
  return `<i data-i="${name}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg></i>`
}
export function setupIcons() {
  for (const el of all('i[data-i]')) el.outerHTML = icon(el.dataset.i!)
}
export function setupCanvas(c: HTMLCanvasElement, max = 2) {
  const ratio = clamp(window.devicePixelRatio || 1, 1, max)
  const w = Math.max(1, c.clientWidth),
    h = Math.max(1, c.clientHeight)
  const width = Math.round(w * ratio),
    height = Math.round(h * ratio)
  if (width !== c.width || height !== c.height) {
    c.width = width
    c.height = height
  }
  const ctx = c.getContext('2d')!
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  return { ctx, w, h, ratio }
}

export function drawMark() {
  const c = canvas('figure')
  c.width = 1140
  c.height = 475
  const ctx = c.getContext('2d')!
  ctx.scale(2.5, 2.5)
  const height = (u: number, v: number) => {
    const sq = (x: number) => x * x
    return (
      83 * Math.exp(-sq((u - 0.38 - v * 0.28) / 0.155) - sq((v - 0.52) / 0.47)) +
      38 * Math.exp(-sq((u - 0.13 - v * 0.07) / 0.12) - sq((v - 0.23) / 0.44)) +
      41 * Math.exp(-sq((u - 0.83 + v * 0.1) / 0.11) - sq((v - 0.82) / 0.34))
    )
  }
  for (let t = 0; t <= 60; t++) {
    const v = t / 60
    const grad = ctx.createLinearGradient(50, 0, 420, 0)
    grad.addColorStop(0, '#3e8b8c08')
    grad.addColorStop(0.18, '#4a949881')
    grad.addColorStop(0.5, '#177f70')
    grad.addColorStop(0.84, '#3f958288')
    grad.addColorStop(1, '#2b767708')
    ctx.strokeStyle = grad
    ctx.lineWidth = t === 33 ? 2 : 0.85
    ctx.globalAlpha = 0.28 + Math.sin(Math.PI * v) ** 0.78 * 0.69
    ctx.beginPath()
    for (let j = 0; j <= 310; j++) {
      const u = j / 310
      const x = 86 + 332 * u - 57 * v,
        y = 92 + 83 * v - 16 * u - height(u, v)
      if (!j) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
}
let toastTimer = 0
export function toast(text: string, ms = 4400) {
  window.clearTimeout(toastTimer)
  q('#toast span').textContent = text
  $('toast').hidden = false
  q('#toast button').onclick = () => ($('toast').hidden = true)
  toastTimer = window.setTimeout(() => ($('toast').hidden = true), ms)
}
export function download(blob: Blob, name: string) {
  const a = document.createElement('a')
  const url = URL.createObjectURL(blob)
  a.href = url
  a.download = name.replace(/[\\/?%*:|"<>]/g, '-')
  document.body.append(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

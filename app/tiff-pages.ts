import { check, MAX_FILE } from './model.ts'
import type { Slot, Channel, RecordFile } from './catalog.ts'
import { directory, type Directory } from './tiff-directory.ts'
import { readPage, usesClassic } from './tiff-strips.ts'

const chunk = 16 * 1024 * 1024
export const isTiff = (path: string) => /\.tiff?$/i.test(path)
// Validate the page count of a TIFF paired with a PNG or array. It must not
// silently lose all but the first page if the stack reader doesn't apply.
export async function singleTiff(file: RecordFile) {
  const d = await directory(file)
  check(d.pages.length === 1, '配对图像需要单页 TIFF，请分别打开')
  const page = d.pages[0]
  check(page.stride * page.height <= MAX_FILE, '配对图像过大，请单独打开 TIFF')
  return readPage(d, page)
}
const cache = new WeakMap<Slot, ReturnType<typeof expand>>()
export function tiffPages(slot: Slot) {
  const reusable = [slot.image, slot.height, slot.x].every(file => !file || file.slice)
  if (!reusable) return expand(slot)
  let promise = cache.get(slot)
  if (!promise) {
    promise = expand(slot)
    cache.set(slot, promise)
  }
  return promise
}

// Numbered stack files belong in independent groups. For an ordinary folder
// sequence, decide with one metadata read, without decoding the pixels.
export async function independentTiff(file: RecordFile) {
  if (!isTiff(file.path) || !file.slice || file.unpack) return false
  if (file.size > MAX_FILE) return true
  try {
    const d = await directory(file)
    const p = d.pages[0]
    return (
      d.big ||
      d.pages.length > 1 ||
      p.height > 1e6 ||
      p.width * p.height * p.channels > 64 * 1024 * 1024 ||
      [10, 12, 14].includes(p.bits) ||
      p.compression === 32773
    )
  } catch {
    return false
  }
}

// Original page indices become 1-based frame numbers. A single very tall page
// uses the same continuous scan-line contract as long raw streams.
async function expand(slot: Slot) {
  const layers = new Map<Channel, Directory>()
  const channels = (['image', 'height', 'x'] as const).filter(ch => slot[ch])
  if (!channels.length || channels.some(ch => !isTiff(slot[ch]!.path) || slot[ch]!.unpack)) return
  let maxRow = 0
  for (const ch of channels) {
    const d = await directory(slot[ch]!)
    layers.set(ch, d)
    const p = d.pages[0]
    maxRow = Math.max(maxRow, p.stride, p.width * p.channels * 2)
  }
  const first = layers.get(channels[0])!.pages
  const { width, height } = first[0]
  for (const d of layers.values()) {
    check(
      d.pages.length === first.length && d.pages[0].width === width && d.pages[0].height === height,
      'TIFF 通道的页数或尺寸不同，请分别打开',
    )
  }
  const whole = [...layers.values()].some(d => d.pages.some(usesClassic))
  if (whole)
    for (const d of layers.values()) {
      if (d.pages.some(usesClassic))
        check(!d.big && d.file.size <= MAX_FILE, '此 TIFF 压缩或分块方式无法按行读取')
      check(height <= 1e6 && d.pages[0].stride * height <= MAX_FILE, '此 TIFF 单页过大，无法按行读取')
    }
  const rows =
    first.length === 1 && !whole ? Math.min(1e6, Math.max(1, Math.floor(chunk / maxRow))) : height
  const split = rows < height
  const count = split ? Math.ceil(height / rows) : first.length
  check(count <= 30000, 'TIFF 采集过长，请分段打开')
  const slots: Slot[] = []
  for (let i = 0, key = 0; i < count; i++) {
    const next: Slot = { number: count === 1 ? slot.number : i + 1 }
    for (const [ch, d] of layers) {
      const p = d.pages[split ? 0 : i]
      const start = split ? i * rows : 0,
        stop = Math.min(start + rows, height)
      next[ch] = { ...d.file, key: --key, unpack: () => readPage(d, p, start, stop) }
    }
    slots.push(next)
  }
  return { slots, pages: first.length, files: layers.size, streamLines: split ? height : undefined }
}

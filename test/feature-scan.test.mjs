import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PeakSearch, describePatch, columnSupport, findMatches } from '../app/matcher.ts'
import { learnFeature, locateFeatures } from '../app/feature.ts'
import { searchTiles } from '../app/feature-scan.ts'
import { areaSize, pace, readWindow } from '../app/window.ts'
import { input, open } from './helpers.mjs'

function raster(width, height, fn) {
  const head = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
  const bytes = new Uint8Array(width * height + head.length)
  bytes.set(head)
  for (let i = head.length, y = 0; y < height; y++) for (let x = 0; x < width; x++) bytes[i++] = fn(x, y)
  return bytes
}
const pattern = (x, y) => 30 + (Math.imul(x * x + 7 * y, y * y + 11 * x) & 191)
const tick = pace()

test('origin tiles count overlapping footprints once in both dimensions for all template limits', () => {
  for (const [w, h, tw, th] of [
    [62, 800000, 8, 8],
    [1024, 71000, 1024, 1024],
    [4096, 95950, 720, 720],
    [27099, 36544, 17, 31],
    [4096, 1024, 1024, 1024],
    [2048, 2048, 1024, 1024],
    [5860, 1024, 1023, 1024],
  ]) {
    const box = { left: 41, right: w + 41, top: 102, bottom: h + 102 }
    let origins = 0,
      pixels = 0
    for (const { bounds, core, pixels: r, dx, dy } of searchTiles(box, { width: tw, height: th })) {
      assert.ok(areaSize(bounds) <= 4500000)
      assert.ok(bounds.left === box.left + dx && bounds.top === box.top + dy)
      assert.ok(core.right + tw - 1 <= bounds.right - bounds.left)
      assert.ok(core.bottom + th - 1 <= bounds.bottom - bounds.top)
      pixels += areaSize(r)
      origins += areaSize(core)
    }
    assert.equal(origins, (w - tw + 1) * (h - th + 1))
    assert.equal(pixels, w * h)
  }
})

test('crossing both seams at once preserves peak scores, support and global suppression including sparse-height scans', async () => {
  const w = 2832,
    h = 91,
    tw = 23,
    th = 19
  const box = { left: 0, top: 0, right: w, bottom: h }
  const plan = [...searchTiles(box, { width: tw, height: th }, 168000)]
  const { right: x0, bottom: y0 } = plan[0].core
  const pos = [
    [x0, y0],
    [x0 - 41, y0 - 13],
    [x0 + 80, y0 + 11],
    [w - tw, h - th],
  ]
  const img = raster(w, h, (x, y) => {
    for (const [u, v] of pos)
      if (x >= u && x < u + tw && y >= v && y < v + th) return pattern(x - u, y - v)
    return x % 150 < 19 ? 0 : 40
  })
  const { engine: e } = await open([input('test.pgm', img)])
  for (const sparse of [false, true]) {
    const { defaults } = await e.open({ id: 0, interpret: 'height' })
    const settings = { ...defaults, missing: sparse ? 0 : null }
    const read = b => readWindow(e, b, 'height', settings, { limit: w * h })
    const whole = await read(box)
    const t = describePatch(await read({ left: x0, top: y0, right: x0 + tw, bottom: y0 + th }), sparse)
    const expected = await findMatches(
      whole,
      t,
      0.86,
      false,
      tick,
      sparse ? columnSupport(whole) : undefined,
    )
    const actual = new PeakSearch(t, 0.86, false)
    for (const cell of plan) {
      const a = await read(cell.bounds)
      await actual.add(a, tick, sparse ? columnSupport(a) : undefined, cell.core, cell.dx, cell.dy)
    }
    assert.deepEqual(actual.finish(), expected)
    assert.deepEqual(expected.found.map(p => [p.x, p.y]).sort(), pos.slice().sort())
  }
})

test('a 9 MP sequence finds the same part at frame boundaries, at a search seam, and at both ends', async () => {
  const w = 64,
    h = 36000,
    tw = 60,
    th = 42
  const box = { left: 0, top: 0, right: w, bottom: 4 * h }
  const tiles = [...searchTiles(box, { width: tw, height: th })]
  const slots = [0, h - 18, tiles[1].dy + tiles[1].core.top, 2 * h - 31, 4 * h - th]
  const files = [0, 1, 2, 3].map(i =>
    input(
      'camera_' + (i + 1) + '.pgm',
      raster(w, h, (x, y) => {
        const line = y + i * h
        for (const top of slots)
          if (line >= top && line < top + th && x >= 2 && x < 2 + tw) return pattern(x - 2, line - top)
        return 20
      }),
    ),
  )
  const { engine, settings } = await open(files)
  const sample = { left: 2, right: tw + 2, top: 0, bottom: th }
  const model = await learnFeature(engine, { settings, channel: 'image', box: sample })
  const spec = { box, model, channel: 'image', similarity: 99.99, expected: 5, local: false }
  const result = await locateFeatures(engine, { spec, settings, scale: {} })
  assert.equal(result.total, w * h * 4)
  assert.equal(result.valid, result.total)
  assert.equal(result.positions, 5 * (h * 4 - th + 1))
  assert.equal(result.positions, result.supported)
  assert.deepEqual(
    result.items.map(p => p.box.top),
    slots,
  )
  assert.equal(result.status, 'ok')
})

test('integer rejection bounds preserve even the best below-threshold score, local alternatives and ties', async () => {
  let seed = 231199
  const rand = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n
  for (let id = 0; id < 36; id++) {
    const w = 102,
      h = 149,
      tw = 19 + rand(19),
      th = 17 + rand(16)
    const box = { left: 0, top: 0, right: w, bottom: h }
    const reverse = !!(id % 2)
    const amp = [2, 255, 15000][id % 3]
    const base = [-29000, 0, 50000, 15][id % 4]
    const p = Float64Array.from({ length: tw * th }, () => rand(amp))
    const a = Float64Array.from({ length: w * h }, () => base + rand(amp))
    for (const [x0, y0] of [
      [0, 0],
      [w - tw, h - th],
      [40, 59],
      [3, 95],
    ]) {
      for (let y = 0; y < th; y++)
        for (let x = 0; x < tw; x++) {
          const i = (y + y0) * w + x + x0
          const z = p[(reverse ? th - y - 1 : y) * tw + x]
          a[i] = base + z + (id % 6 === 0 || y0 === 59 ? rand(1 + Math.floor(amp / 3)) : 0)
        }
    }
    if (id % 4 === 1) a.fill(base, w * 33, w * 56)
    if (id % 5 === 3) a[0] = -65000
    const crop = ({ left, top, right, bottom }) => {
      const width = right - left,
        height = bottom - top
      const data = new Float64Array(width * height)
      for (let y = 0; y < height; y++)
        data.set(a.subarray((top + y) * w + left, (top + y) * w + right), y * width)
      return { data, width, height, valid: data.length }
    }
    const t = describePatch({ width: tw, height: th, data: p })
    if (id % 5 === 4) t.values.splice(1, 3, null, null, null)
    const threshold = [1, 0.91, 0.82, 0.7, 0.95][id % 5],
      local = id % 4 === 1
    const expected = await findMatches(crop(box), t, threshold, local, tick, undefined, reverse)
    const search = new PeakSearch(t, threshold, local, reverse)
    for (const c of searchTiles(box, t, 6100)) {
      await search.add(crop(c.bounds), tick, undefined, c.core, c.dx, c.dy)
    }
    assert.deepEqual(search.finish(), expected, 'case ' + id)
  }
})

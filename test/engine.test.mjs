import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync } from 'fflate'
import { catalog } from '../app/catalog.ts'
import { Engine } from '../app/data.ts'
import { lineCount, mono, LRU } from '../app/model.ts'
import { sectionCSV, regionCSV } from '../app/measure.ts'
import { Camera, positions, paintCloud } from '../app/camera.ts'
import { plyBlob } from '../app/scene.ts'
import { makeCloud } from '../app/cloud.ts'
import { getRegion, findPeaks, grille, coverage } from '../app/analysis.ts'
import { missingFrames } from '../app/sidebar.ts'
import { Viewport } from '../app/view.ts'
import { boxHandle } from '../app/region-handles.ts'
import { Registration } from '../app/register.ts'
import { pixels } from '../app/pixels.ts'
import { input, pgm, tiff, open } from './helpers.mjs'

function capture(numbers = [2, 3]) {
  return numbers.flatMap(n => [
    input(
      `set/assembly_${n}.pgm`,
      pgm(2, 2, (x, y) => 10 * n + y * 2 + x),
    ),
    input(`set/assembly_${n}_R.tif`, tiff({ values: [n * 10, n * 10 + 1, n * 10 + 2, n * 10 + 3] })),
    input(`set/assembly_${n}_X.tif`, tiff({ values: [-2, -1, 0, 1] })),
  ])
}
test('index groups numeric channels, keeps gaps and filters metadata', async () => {
  const entries = [
    ...capture([3, 2, 11]),
    input('set/.hidden.pgm', pgm(1, 1)),
    input('set/control.cfg', 'a'),
    input('set/._1_R.tif', 'header'),
    input('set/radar-in.txt', '3 2 1'),
  ]
  const { ds, index, engine, settings } = await open(entries)
  assert.equal(index.skipped, 4)
  assert.equal(index.groups.length, 1)
  assert.equal(ds.paired, true)
  assert.deepEqual(
    ds.listed.map(f => f.number),
    [2, 3, 11],
  )
  assert.equal(ds.gaps, 7)
  assert.equal(lineCount(ds), 20)
  assert.equal((await engine.probe({ col: 1, line: 4 }, settings)).value, undefined)
  await assert.rejects(engine.section(4, 'height', settings))
})
test('same frame in different folders or duplicate files cannot overwrite one another', async () => {
  const f = input('a/2.pgm', pgm(1, 1))
  const { entries } = await catalog([f, f, input('b/2.pgm', pgm(1, 1))])
  assert.equal(entries.length, 3)
  assert.equal(entries.filter(e => e.info.issues.length > 0).length, 1)
})
test('like-named channel folders demultiplex sibling sequences without crossing the parent folder', async () => {
  const paths = ['a', 'b'].flatMap(c =>
    ['gray', 'depth', 'X'].flatMap(dir =>
      [1, 2].map(i =>
        input(
          c + '/' + dir + '/frame' + i + '.pgm',
          pgm(3, 2, (x, y) => (dir === 'X' ? x : dir === 'depth' ? 10 * i : y)),
        ),
      ),
    ),
  )
  const { engine, ds, index } = await open(paths)
  assert.equal(index.groups.length, 2)
  assert.equal(ds.files, 6)
  assert.equal(ds.paired, true)
  const p = await engine.probe({ line: 3, col: 2 }, ds.defaults)
  assert.deepEqual([p.image[0], p.x, p.value], [1, 2, 20])
  const pair = await open([input('plate.pgm', pgm(2, 2)), input('plate_R.tiff', tiff())])
  assert.equal(pair.index.groups.length, 1)
  assert.equal(pair.ds.files, 2)
})
test('exported profile CSV retains the sensor axis, row numbers and masked values on reopening', async () => {
  const { ds, engine, settings } = await open(capture())
  settings.offset = 1
  settings.floor = 31
  const orig = await engine.section(1, 'height', settings)
  const csv = sectionCSV(orig, ds, 1)
  const loaded = await open([input('section.csv', '\ufeff' + csv)])
  const curve = await loaded.engine.section(0, 'height', loaded.settings)
  assert.deepEqual(curve.x, orig.x)
  assert.deepEqual(curve.valid, orig.valid)
  assert.deepEqual(curve.values, orig.values)
  assert.deepEqual(loaded.ds.record, { frame: 3, row: 0, scanLine: 1 })
  assert.equal(sectionCSV(curve, loaded.ds, 0), csv)
  const gray = sectionCSV(await engine.section(3, 'image', settings), ds, 1)
  const thumb = await open([input('intensity.csv', gray)])
  assert.equal(thumb.ds.ordinate, 'gray')
  assert.equal(thumb.ds.kind, 'profile')
  assert.deepEqual([...(await thumb.engine.section(0, 'height', thumb.settings)).values], [32, 33])
})
test('large numeric gaps do not turn timestamps into sparse multi-year sequences', async () => {
  const { entries } = await catalog([
    input('a/1740000001.pgm', pgm(1, 1)),
    input('a/1840000002.pgm', pgm(1, 1)),
  ])
  assert.equal(entries.length, 2)
})
test('released ZIP names merge by direction without traversing parent entries', async () => {
  const entries = [1, 2].map(n =>
    input(
      `lr-out-00${n}-00${n}.zip`,
      zipSync({
        [`20240301/out/LR-2D/${n}~2024-3-1_1_2_3.pgm`]: pgm(2, 2),
        [`20240301/out/LR-3D/${n}_R.tiff`]: new Uint8Array(tiff()),
        '../outside.pgm': pgm(2, 2),
      }),
    ),
  )
  const { ds, index } = await open(entries)
  assert.equal(index.skipped, 2)
  assert.equal(ds.files, 4)
  assert.equal(ds.frames, 2)
  assert.equal(ds.presets, '')
  assert.equal(ds.defaults.offset, 0)
})
test('a corrupt start can be skipped, and a failed group switch preserves the active data', async () => {
  const entries = [
    input('s/001.pgm', 'truncated'),
    input('s/002.pgm', pgm(2, 2)),
    input('s/bad.csv', 'not numeric'),
  ]
  const { ds, engine } = await open(entries)
  assert.ok(ds.issues.length)
  assert.equal(await engine.layer(1, 'image'), undefined)
  await assert.rejects(engine.select({ id: 1 }))
  assert.equal(engine.active, ds)
  assert.ok(await engine.layer(2, 'image'))
})
test('a mismatched frame may be reviewed separately without distorting the sequence', async () => {
  const { engine } = await open([input('s/01.pgm', pgm(2, 2)), input('s/02.pgm', pgm(3, 2))])
  await assert.rejects(engine.layer(2, 'image'), /尺寸/)
  const one = await engine.select({ id: 0, solo: 2 })
  assert.equal(one.active.cols, 3)
})
test('cross-frame offset applies to X and R once and to the same row in every view', async () => {
  const { engine, ds, settings } = await open(capture())
  settings.offset = 1
  settings.reverse = true
  const point = await engine.probe({ line: 1, col: 1 }, settings)
  assert.deepEqual([point.frame, point.row, point.depthFrame, point.depthRow], [2, 1, 3, 0])
  assert.equal(point.image[0], 23)
  assert.equal(point.value, 31)
  assert.equal(point.x, -1)
  assert.equal(point.valid, true)
  const curve = await engine.section(1, 'height', settings)
  assert.deepEqual([...curve.values], [30, 31])
  assert.equal(sectionCSV(curve, ds, 1).split('\r\n')[2], '3,0,1,-1,31,1,1')
  const cloud = await makeCloud(engine, { left: 0, right: 2, top: 1, bottom: 2 }, settings)
  assert.deepEqual([...cloud.xyz], [-2, 1, 30, -1, 1, 31])
  assert.deepEqual([...cloud.origin], [0, 1, 1, 1])
  assert.deepEqual([...cloud.texture.samples], [22, 23])
  const colors = paintCloud(cloud, settings, true)
  assert.deepEqual([...colors], [22, 22, 22, 23, 23, 23])
  const bytes = await plyBlob(cloud, colors, { ds, settings }).arrayBuffer()
  const header = new TextDecoder().decode(bytes).split('end_header\n')[0] + 'end_header\n'
  assert.match(header, /height_offset_lines 1/)
  const raw = new DataView(bytes, header.length)
  assert.deepEqual([raw.getUint32(35, true), raw.getUint32(39, true)], [3, 0])
  assert.equal((await engine.probe({ line: 3, col: 0 }, settings)).value, undefined)
  settings.offset = -1
  assert.equal((await engine.probe({ line: 2, col: 1 }, settings)).value, 23)
})
test('paired validity and user thresholds never change the source numbers', async () => {
  const { engine, settings } = await open(capture())
  settings.floor = 21
  settings.ceiling = 30
  settings.missing = 22
  const p = await engine.probe({ line: 0, col: 0 }, settings)
  assert.equal(p.value, 20)
  assert.equal(p.valid, false)
  const s = await engine.section(1, 'height', settings)
  assert.deepEqual([...s.valid], [0, 1])
  assert.deepEqual([...s.values], [22, 23])
  const cloud = await makeCloud(engine, { left: 0, right: 2, top: 0, bottom: 4 }, settings)
  assert.deepEqual([...cloud.xyz], [-1, 0, 21, 1, 1, 23, -2, 2, 30])
  const roi = await getRegion(engine, {
    channel: 'height',
    box: { left: 0, right: 2, top: 0, bottom: 4 },
    sampleBand: false,
    settings,
  })
  assert.equal(roi.valid, 3)
  assert.equal(roi.min, 21)
  assert.equal(roi.max, 30)
  assert.ok(Math.abs(roi.mean - 74 / 3) < 1e-10)
  assert.ok(Number.isNaN(roi.data.at(-1)))
})
test('missing X in a paired sequence preserves the range reading but excludes it from coverage and points', async () => {
  const { ds, engine, settings } = await open(capture().filter(f => !f.path.endsWith('3_X.tif')))
  assert.deepEqual(missingFrames(ds, settings), [{ frame: 3, label: '缺 X', line: 3 }])
  const probe = await engine.probe({ line: 2, col: 0 }, settings)
  assert.equal(probe.value, 30)
  assert.equal(probe.valid, false)
  assert.equal(probe.x, undefined)
  const box = { top: 0, bottom: 4, left: 0, right: 2 }
  const r = await getRegion(engine, {
    channel: 'height',
    box,
    sampleBand: false,
    settings,
    byLine: true,
  })
  assert.deepEqual([...coverage(r, 90).values], [100, 100, 0, 0])
  assert.deepEqual([...(await engine.section(2, 'height', settings)).valid], [0, 0])
  assert.equal((await makeCloud(engine, box, settings)).sampled, 4)
})
test('region order follows the view while CSV identifies the source indices', async () => {
  const { ds, engine, settings } = await open(capture())
  settings.reverse = true
  const roi = await getRegion(engine, {
    channel: 'image',
    box: { left: 0, right: 2, top: 0, bottom: 4 },
    sampleBand: false,
    settings,
  })
  assert.deepEqual([...roi.data], [32.5, 30.5, 22.5, 20.5])
  assert.ok(regionCSV(roi, undefined, ds, 0).split('\r\n')[1].startsWith('0,3,1,,32.5,2'))
})
test('line coverage tracks raw rows through gap, offset, inversion, tolerance changes and CSV', async () => {
  const { ds, engine, settings } = await open(capture([2, 4, 5]))
  settings.scan = false
  settings.reverse = true
  settings.offset = 1
  settings.floor = 23
  const box = { top: 0, bottom: 7, left: 0, right: 2 }
  const r = await getRegion(engine, {
    channel: 'height',
    box,
    sampleBand: false,
    settings,
    byLine: true,
  })
  const report = coverage(r, 75)
  assert.deepEqual([...report.values], [100, 100, 100, 100, 0, 0, 50])
  assert.deepEqual(report.ranges, [[0, 3]])
  assert.equal(report.where, 0)
  assert.equal(report.longest, 3)
  assert.equal(report.below, 3)
  const half = coverage(r, 50)
  assert.deepEqual(half.ranges, [[1, 3]])
  assert.equal(half.below, 2)
  assert.equal(coverage(r, 0).below, 0)
  assert.throws(() => coverage(r, 101))
  const csv = regionCSV(r, undefined, ds, settings.offset, report, settings).trim().split('\r\n')
  const loaded = await open([input('coverage.csv', csv.join('\n'))])
  const curve = await loaded.engine.section(0, 'height', loaded.settings)
  assert.equal(loaded.ds.ordinate, 'coverage')
  assert.deepEqual(curve.values, report.values)
  assert.ok(curve.valid.every(v => v === 1))
  assert.match(csv[0], /coverage_percent,limit_percent,review/)
  assert.equal(csv.at(-1), '6,2,1,,23,1,,0,1,0,6,50,75,1,23,,,1')
  assert.equal(csv.at(-2), '5,3,0,,,0,,0,1,0,6,0,75,1,23,,,1')
  assert.deepEqual(missingFrames(ds, settings), [
    { frame: 3, label: '缺帧', line: 3 },
    { frame: 6, label: '缺高度', line: 7 },
  ])
})
test('line coverage preserves the denominator if all samples are filtered out', async () => {
  const { engine, settings } = await open(capture())
  settings.ceiling = -10
  const box = { top: 0, bottom: 4, left: 0, right: 2 }
  const r = await getRegion(engine, {
    channel: 'height',
    box,
    sampleBand: false,
    settings,
    byLine: true,
  })
  assert.ok(Number.isNaN(r.mean))
  const q = coverage(r, 90)
  assert.equal(q.below, 4)
  assert.equal(q.longest, 4)
  assert.deepEqual(q.ranges, [[0, 4]])
  assert.deepEqual([...q.values], [0, 0, 0, 0])
})
test('tile reduction uses both return parities, respects masks and keeps edge slopes continuous', async () => {
  const { settings } = await open(capture())
  const source = Float32Array.from({ length: 32 * 32 }, (_, i) => (i % 2 === 1 ? NaN : 30))
  const job = { frame: 1, channel: 'height', bin: 16 }
  const result = pixels(mono(source, 32, 32, 'r'), job, settings)
  assert.deepEqual(
    [3, 7, 11, 15].map(i => result.data[i]),
    [255, 255, 255, 255],
  )
  const ramp = mono(
    Float32Array.from({ length: 25 }, (_, i) => Math.floor(i / 5) * 0.01),
    5,
    5,
    'r',
  )
  settings.height.low = 0
  settings.height.high = 50
  const data = pixels(ramp, { ...job, bin: 1 }, settings).data
  assert.deepEqual([...data.slice(0, 4)], [...data.slice(20, 24)])
})
test('cloud dimensions, masking, vertical step and surface axes', async () => {
  const { ds, engine, settings } = await open([input('m.csv', 'X,Z\n-2,0\n0,-1\n2,3')])
  assert.equal(ds.kind, 'profile')
  assert.equal(ds.axis, true)
  const r = await engine.section(0, 'height', settings)
  assert.deepEqual([...r.valid], [1, 1, 1])
  const pts = await open([input('track.xyz', '1.5 2 -3\n5 8 0\n9 0 8\n')])
  pts.settings.floor = 0
  const data = await makeCloud(pts.engine, {}, pts.settings)
  assert.deepEqual([...data.xyz], [5, 8, 0, 9, 0, 8])
})
test('viewport transpose, direction, anchored zoom, and inverse mapping', async () => {
  const { ds, settings } = await open(capture([2, 3, 4, 5, 6, 7]))
  for (const scan of [true, false])
    for (const reverse of [true, false]) {
      const v = new Viewport(ds, { ...settings, scan, reverse })
      v.resize(800, 600)
      v.fit()
      const sample = v.to(4.5, 1.5)
      assert.deepEqual(v.pixel(sample), { line: 4, col: 1 })
      const pt = { x: 405, y: 315 }
      v.zoomTo(v.scale * 20)
      const before = v.from(pt)
      v.zoomTo(v.scale * 1.4, pt)
      assert.ok(Math.abs(v.from(pt).line - before.line) < 1e-9)
      assert.ok(Math.abs(v.from(pt).col - before.col) < 1e-9)
      v.fit()
      assert.deepEqual(v.area, { left: 0, right: 2, top: 0, bottom: 12 })
      v.zoomTo(1)
      assert.equal(v.scale, 1)
      v.resize(720, 480)
      assert.equal(v.scale, 1)
    }
})
test('resize and move source rectangles under every orientation, respecting bounds and half-open ends', () => {
  const b = { left: 40, right: 100, top: 20, bottom: 90 }
  for (const scan of [true, false])
    for (const reverse of [true, false]) {
      const v = new Viewport({ cols: 220, first: 1, last: 1, rows: 150, listed: [] }, { scan, reverse })
      v.resize(800, 600)
      v.fit()
      const grab = (r, c) => boxHandle(v, b, v.to(r, c))
      assert.equal(grab(50, 70), undefined)
      assert.equal(grab(5, 10), undefined)
      const first = grab(20, 40)
      assert.equal(first.cursor, reverse ? 'nesw-resize' : 'nwse-resize')
      assert.deepEqual(first.to(v.to(4, 18)), { ...b, top: 4, left: 18 })
      assert.deepEqual(first.to(v.to(106, 103)), { ...b, top: 89, left: 99 })
      assert.deepEqual(grab(90, 100).to(v.to(170, 270)), { ...b, bottom: 150, right: 220 })
      assert.deepEqual(grab(90, 40).to(v.to(60, 13)), { ...b, bottom: 60, left: 13 })
      assert.deepEqual(grab(20, 100).to(v.to(4, 119)), { ...b, top: 4, right: 119 })
      const side = grab(55, 40.7)
      assert.equal(side.cursor, 'move')
      assert.deepEqual(side.to(v.to(55, 40.7)), b)
      assert.deepEqual(side.to(v.to(5, -10)), { left: 0, right: 60, top: 0, bottom: 70 })
      assert.deepEqual(side.to(v.to(149, 219)), { left: 160, right: 220, top: 80, bottom: 150 })
    }
})
test('registration is monotone, invertible and uses valid reference bands', () => {
  const data = JSON.parse(readFileSync(new URL('../assets/registration.json', import.meta.url)))
  const reg = new Registration(data)
  let previous = Infinity
  for (let at = 0; at < data.length; at += 17) {
    const p = reg.map('out', at, 310)
    assert.ok(p.line < previous)
    previous = p.line
    const q = reg.map('in', p.line, p.col)
    assert.ok(Math.abs(q.line - at) < 1e-3 && Math.abs(q.col - 310) < 1e-3)
  }
  assert.ok(
    grille(
      { presets: 'out', cols: 4096, rows: 950, first: 32, last: 132, defaults: { image: {} } },
      'left',
      1300,
    ),
  )
})
test('peak rules reject constant and missing frames without assuming a grille size', () => {
  assert.equal(findPeaks(new Float64Array(300)), undefined)
  const signal = Float64Array.from({ length: 800 }, (_, i) => 60 - 58 * Math.cos((2 * Math.PI * i) / 80))
  const result = findPeaks(signal)
  assert.equal(result.main.length, 10)
  assert.equal(result.pitch, 80)
  signal[70] = NaN
  assert.equal(findPeaks(signal), undefined)
})
test('large survey coordinates keep sub-unit detail and picking tests depth', async () => {
  const { ds, settings } = await open([input('data.xyz', '-1 1 1\n2 2 2')])
  const xyz = Float64Array.of(1e8, -1e8, 1, 1e8, -1e8, 2, 1e8 + 0.01, -1e8, 1)
  const vertices = positions({ xyz }, ds, settings)
  assert.ok(vertices[0] !== vertices[6])
  const cam = new Camera(vertices)
  cam.preset('front')
  const pose = cam.pose(600, 400)
  const picked = cam.pick({ x: pose.cx + vertices[0] * pose.scale, y: pose.cy }, pose)
  assert.equal(picked, 1)
})
test('LRU frees the least recently used raster on pressure', () => {
  const removed = [],
    cache = new LRU(10, x => removed.push(x))
  cache.set('a', 2, 4)
  cache.set('b', 7, 4)
  cache.get('a')
  cache.set('c', 8, 4)
  assert.deepEqual(removed, [7])
  cache.clear()
  assert.deepEqual(removed, [7, 2, 8])
})
test('too little data and unsupported empty selection give readable errors', async () => {
  const engine = new Engine()
  await assert.rejects(engine.index([input('.hidden.csv', '1,2'), input('other.exe', '123')]), /未找到/)
})

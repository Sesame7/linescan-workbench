import test from 'node:test'
import assert from 'node:assert/strict'
import { encode } from 'fast-png'
import jpeg from 'jpeg-js'
import { input, open, pgm } from './helpers.mjs'
import { Engine } from '../app/data.ts'
import { decodeImage } from '../app/images.ts'
import { foreground, overlap, masksCSV, inspectMasks } from '../app/masks.ts'
import { defaultSurface, inspectSurface, surfaceStatus } from '../app/surface.ts'
import { surfaceCSV } from '../app/surface-output.ts'

const scene = pgm(16, 12, (x, y) => (x >= 3 && x < 8 && y >= 4 && y < 7 ? 10 : 110))
const label = pgm(16, 12, (x, y) => (x >= 4 && x < 9 && y >= 4 && y < 7 ? 85 : 0))
const job = settings => ({
  settings,
  scale: {},
  spec: {
    ...defaultSurface(),
    box: { left: 0, top: 0, right: 16, bottom: 12 },
    channel: 'image',
    tolerance: 30,
  },
})
test('match only explicit one-to-one masks and split numbered independent images', async () => {
  const inputs = [
    input('test/crack/12.pgm', scene),
    input('ground_truth/crack/12_mask.pgm', label),
    input('part/images/004.pgm', scene),
    input('part/labels/004.pgm', label),
    input('part/images/005.pgm', scene),
    input('part/masks/005.pgm', label),
    input('partA/Part1.pgm', scene),
    input('partA/Part1_LABEL.pgm', label),
    input('partA/Part2.pgm', scene),
    input(
      'partA/Part2_LABEL.pgm',
      pgm(16, 12, () => 0),
    ),
  ]
  const { engine, ds, index } = await open(inputs.reverse())
  assert.equal(index.groups.length, 5)
  assert.ok(index.groups.every(g => g.annotation))
  const { entries, current } = await inspectMasks(engine, true)
  assert.equal(engine.active.id, ds.id)
  assert.equal(current, undefined)
  assert.equal(entries.filter(e => e.duplicateOf).length, 4)
  assert.ok(entries.every(e => e.conflict))
  assert.ok(entries.every(e => e.imageHash?.length === 64 && e.labelHash?.length === 64))
  assert.deepEqual(entries.map(e => e.pixels).sort(), [0, 15, 15, 15, 15])
  assert.ok(entries.every(e => !e.issue))
  const first = entries.find(e => e.pixels)
  assert.deepEqual(first.box, { left: 4, top: 4, right: 9, bottom: 7 })
  assert.match(await masksCSV(entries).text(), /Part2_LABEL.pgm/)
  assert.equal((await inspectMasks(engine, false)).entries.length, 1)
  assert.equal((await inspectMasks(engine, false)).current.length, 192)
  const ambiguous = await new Engine().index([
    input('thing.pgm', scene),
    input('thing_mask.pgm', label),
    input('thing_label.pgm', label),
    input('elsewhere/alone.pgm', scene),
    input('alone_label.pgm', label),
  ])
  assert.ok(ambiguous.groups.every(g => !g.annotation))
})
test('nonzero gray labels, alpha, holes and eight-neighbour components', async () => {
  const alpha = Uint8Array.of(80, 80, 80, 255, 0, 60, 0, 0, 0, 0, 0, 255, 7, 7, 7, 55)
  const r = { width: 2, height: 2, channels: 4, data: alpha }
  assert.deepEqual([...foreground(r)], [1, 0, 0, 1])
  alpha[7] = 254
  assert.throws(() => foreground(r), /灰度/)
  const mask = pgm(16, 12, (x, y) => (y === x || (x === 15 && y === 1) ? 1 : 0))
  const { engine } = await open([input('a.pgm', scene), input('a_mask.pgm', mask)])
  const {
    entries: [e],
  } = await inspectMasks(engine, false)
  assert.equal(e.regions, 2)
  assert.equal(e.pixels, 13)
  assert.deepEqual(e.box, { left: 0, top: 0, right: 12, bottom: 12 })
})
test('masks score the final output and have no effect on measurements, threshold or verdict', async () => {
  for (const tolerance of [30, null]) {
    let before
    for (const mask of [null, label, pgm(16, 12, () => 0), pgm(3, 3), Uint8Array.of(1)]) {
      const { engine, settings, ds } = await open([
        input('f.pgm', scene),
        ...(mask ? [input('f_mask.pgm', mask)] : []),
      ])
      const q = job(settings)
      q.spec.tolerance = tolerance
      const s = await inspectSurface(engine, q)
      const { overlap: o, maskIssue, ...result } = s
      if (!mask) {
        before = result
        assert.equal(o, undefined)
        continue
      }
      assert.deepEqual(result, before)
      assert.deepEqual(surfaceStatus(s), surfaceStatus(before))
      if (mask === label) {
        assert.deepEqual([o.hit, o.extra, o.missed, o.clear, o.unknown], [12, 3, 3, 174, 0])
        assert.equal(o.precision, 0.8)
        assert.equal(o.recall, 0.8)
        assert.equal(o.iou, 2 / 3)
        const csv = await surfaceCSV(ds, q, s).text()
        assert.match(csv, /false_negative_pixels/)
        assert.match(csv, /f_mask.pgm,12,3,3,174/)
      } else if (o) {
        assert.equal(o.extra, 15)
        assert.equal(o.recall, undefined)
        assert.equal(o.iou, 0)
      } else {
        assert.ok(maskIssue)
        const {
          entries: [item],
        } = await inspectMasks(engine, false)
        assert.ok(item.issue)
        assert.equal(item.pixels, undefined)
      }
    }
  }
})
test('overlap uses native image coordinates and never silently counts missing pixels', () => {
  const truth = Uint8Array.of(1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 1)
  const box = { left: 1, top: 1, right: 4, bottom: 3 }
  const o = overlap(
    truth,
    5,
    box,
    Float64Array.of(3, 0, NaN, NaN, 0, 7),
    Uint8Array.of(1, 0, 0, 0, 0, 1),
  )
  assert.deepEqual([...o.map], [1, 3, 4, 4, 0, 2])
  assert.deepEqual([o.hit, o.extra, o.missed, o.clear, o.unknown, o.unknownTarget], [1, 1, 1, 1, 2, 1])
  const empty = overlap(new Uint8Array(15), 5, box, new Float64Array(6), new Uint8Array(6))
  assert.equal(empty.iou, undefined)
  assert.equal(empty.precision, undefined)
  assert.equal(empty.recall, undefined)
})
test('JPEG, packed grayscale, indexed PNG and inverted monochrome BMP decode in Node', async () => {
  const data = Buffer.alloc(4 * 8 * 8, 177)
  const photo = jpeg.encode({ width: 8, height: 8, data }, 95).data
  const r = await decodeImage(Uint8Array.from(photo).buffer, 'jpg')
  assert.equal(r.width, 8)
  assert.ok(Math.abs(r.data[0] - 177) < 2)
  const bitmap = [1, 0, 1, 0, 1, 0]
  for (const palette of [
    undefined,
    [
      [255, 255, 255],
      [0, 0, 0],
    ],
  ]) {
    const file = encode({
      width: 3,
      height: 2,
      depth: 1,
      channels: 1,
      palette,
      data: Uint8Array.of(0xa0, 0x40),
    })
    const mask = foreground(await decodeImage(file.slice().buffer, 'png'))
    assert.deepEqual([...mask], palette ? bitmap.map(n => 1 - n) : bitmap)
  }
  const b = new Uint8Array(70)
  const v = new DataView(b.buffer)
  b.set([66, 77])
  for (const [off, value] of [
    [2, 70],
    [10, 62],
    [14, 40],
    [18, 3],
    [22, 2],
    [26, 1],
    [28, 1],
  ])
    v.setUint32(off, value, true)
  b.set([255, 255, 255], 54)
  b[62] = 0x40
  b[66] = 0xa0
  assert.deepEqual(
    [...foreground(await decodeImage(b.buffer, 'bmp'))],
    bitmap.map(n => 1 - n),
  )
})

test('height surfaces share verification, equivalent binary masks are not conflicting', async () => {
  const field = encode({
    width: 16,
    height: 12,
    channels: 1,
    depth: 16,
    data: Uint16Array.from(scene.slice(-192), x => x + 500),
  })
  const inputs = ['a', 'b'].flatMap((n, i) => [
    input(n + '.png', field),
    input(
      n + '_mask.pgm',
      pgm(16, 12, (x, y) => (x >= 4 && x < 9 && y >= 4 && y < 7 ? 1 + i : 0)),
    ),
  ])
  const { engine, settings, ds } = await open(inputs)
  assert.equal(ds.kind, 'height')
  const { entries } = await inspectMasks(engine, true)
  assert.equal(entries[1].duplicateOf, entries[0].name)
  assert.ok(entries.every(e => !e.conflict))
  const q = job(settings)
  q.spec.channel = 'height'
  assert.equal((await inspectSurface(engine, q)).overlap.hit, 12)
})
